import logger from "../middleware/logger.js";
import User from "../models/User.js";
import LoginActivity from "../models/LoginActivity.js";
import Referral from "../models/Referral.js";
import jwt from "jsonwebtoken";
import config from "../config/config.js";
import { getAdminRecipientEmails, sendTemplateEmail } from "../services/emailService.js";
import { initFirebaseAdmin } from "../services/firebaseAdmin.js";
import {
  buildEmailIdentityQuery,
  normalizeEmailAddress,
} from "../utils/emailIdentity.js";

export const register = async (req, res, next) => {
  try {
    const {
      uid,
      email,
      firstName,
      lastName,
      phoneNumber,
      accountType,
      country,
      referralCode,
      dateOfBirth,
      occupation,
      address,
      city,
      postalCode,
      taxId,
      howDidYouHearAboutUs,
      experienceLevel,
    } = req.body;

    // Check if required fields are provided
    if (!uid || !email || !firstName || !lastName) {
      return res.status(400).json({
        success: false,
        message: "Missing required fields for registration",
        requiredFields: ["uid", "email", "firstName", "lastName"],
      });
    }

    // Check if user already exists
    let user = await User.findOne({ $or: [{ email }, { uid }] });

    if (user) {
      // If user exists but needs to be synced with Firebase
      logger.info(
        `User already exists in database, updating Firebase info: ${email}`,
      );

      // Update existing user with any new information
      user.uid = uid; // Ensure UID is set
      if (!user.authMethod) {
        user.authMethod = "google";
      }
      user.firstName = firstName || user.firstName;
      user.lastName = lastName || user.lastName;
      user.phoneNumber = phoneNumber || user.phoneNumber;
      user.updatedAt = new Date();

      // Update additional fields if provided
      if (accountType) user.accountType = accountType;
      if (country) user.country = country;

      // Update address info if provided
      if (address || city || postalCode || country) {
        user.address = {
          ...user.address,
          street: address || user.address?.street,
          city: city || user.address?.city,
          postalCode: postalCode || user.address?.postalCode,
          country: country || user.address?.country,
        };
      }

      // Update additional info if provided
      if (occupation) user.occupation = occupation;
      if (dateOfBirth) user.dateOfBirth = dateOfBirth;
      if (taxId) user.taxId = taxId;

      await user.save();
    } else {
      // Create new user if they don't exist
      logger.info(`Creating new user: ${email}`);

      // Generate a unique referral code if not provided
      const generatedReferralCode =
        referralCode ||
        Math.random().toString(36).substring(2, 8).toUpperCase();

      // Create a new user
      user = new User({
        uid,
        email,
        firstName,
        lastName,
        authMethod: "google",
        phoneNumber,
        accountType: accountType || "individual",
        country,
        referralCode: generatedReferralCode,
        address: {
          street: address,
          city,
          postalCode,
          country,
        },
        dateOfBirth,
        occupation,
        taxId,
        howDidYouHearAboutUs,
        experienceLevel: experienceLevel || "beginner",
        kycStatus: "not_submitted",
        role: "user",
        status: "active",
        balance: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await user.save();

      // Notify admins of new signup (do not block registration if email fails)
      try {
        const adminEmails = await getAdminRecipientEmails();
        if (adminEmails.length) {
          sendTemplateEmail({
            templateKey: "new_signup_admin",
            to: adminEmails,
            variables: {
              name: `${user.firstName || ""} ${user.lastName || ""}`.trim() || "(no name)",
              email: user.email,
              userId: user._id?.toString(),
              country: user.country || "",
              time: new Date().toISOString(),
            },
            customId: "event:new-signup",
          }).catch((err) => {
            logger.error("Failed to send new signup admin email", {
              message: err?.message,
            });
          });
        }
      } catch (err) {
        logger.error("New signup admin email setup failed", { message: err?.message });
      }

      // Process referral if a valid referral code was provided
      if (referralCode) {
        const referrer = await User.findOne({ referralCode });
        if (referrer) {
          logger.info(
            `Processing referral for user ${email} with referrer ${referrer.email}`,
          );

          // Set referredBy on the new user
          user.referredBy = referrer._id;
          await user.save();

          // Create referral record
          const referral = new Referral({
            referrer: referrer._id,
            referee: user._id,
            code: referralCode,
            status: "pending",
            rewards: {
              referrerBonus: 0,
              refereeBonus: 0,
              currency: "USD",
            },
          });

          await referral.save();

          // Update referrer stats
          referrer.referralStats.totalReferrals = (referrer.referralStats.totalReferrals || 0) + 1;
          await referrer.save();

          logger.info(`Referral record created for referee ${user.email}`);
        } else {
          logger.warn(`Invalid referral code provided: ${referralCode}`);
        }
      }
    }

    // Generate a JWT token
    const token = jwt.sign(
      { id: user._id, email: user.email, role: user.role },
      config.auth.jwtSecret,
      { expiresIn: config.auth.jwtExpiry },
    );

    res.status(201).json({
      success: true,
      message: "User registered successfully",
      token,
      user: {
        id: user._id,
        uid: user.uid,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        balance: user.balance,
        bonusBalance: user.bonusBalance,
        referralCode: user.referralCode,
        kycStatus: user.kycStatus,
        createdAt: user.createdAt,
      },
    });
  } catch (error) {
    logger.error("Error in user registration:", error);
    next(error);
  }
};

// Google Authentication
export const googleAuth = async (req, res, next) => {
  try {
    const {
      uid,
      email,
      firstName,
      lastName,
      displayName,
      phoneNumber,
      photoURL,
      firebaseToken,
      loginType,
    } = req.body;

    // Check if required fields are provided
    if (!uid || !email) {
      return res.status(400).json({
        success: false,
        message: "Missing required fields for Google authentication",
        requiredFields: ["uid", "email"],
      });
    }

    if (!firebaseToken) {
      return res.status(401).json({
        success: false,
        message: "A valid Google sign-in session is required.",
      });
    }

    const firebaseAdmin = initFirebaseAdmin();
    if (!firebaseAdmin?.auth) {
      return res.status(503).json({
        success: false,
        message: "Authentication service is temporarily unavailable.",
      });
    }

    let decodedFirebaseToken;
    try {
      decodedFirebaseToken = await firebaseAdmin
        .auth()
        .verifyIdToken(firebaseToken);
    } catch (error) {
      logger.warn(
        `Firebase token verification failed during Google authentication: ${error.code || error.message}`,
      );
      return res.status(401).json({
        success: false,
        message: "Your Google sign-in session is invalid or expired.",
      });
    }

    if (
      decodedFirebaseToken.uid !== uid ||
      normalizeEmailAddress(decodedFirebaseToken.email) !==
        normalizeEmailAddress(email) ||
      decodedFirebaseToken.firebase?.sign_in_provider !== "google.com" ||
      decodedFirebaseToken.email_verified !== true
    ) {
      return res.status(401).json({
        success: false,
        message: "A verified Google sign-in session is required.",
      });
    }

    // Check if user already exists
    const emailIdentityQuery = buildEmailIdentityQuery(email);
    let user = await User.findOne({
      $or: [{ uid }, ...emailIdentityQuery.$or],
    });

    if (user) {
      logger.info(
        `Google user already exists in database, updating info: ${email}`,
      );

      user.uid = uid;
      user.firstName = firstName || user.firstName;
      user.lastName = lastName || user.lastName;
      user.phoneNumber = phoneNumber || user.phoneNumber;
      user.profileImage = photoURL || user.profileImage;
      user.loginType = loginType || user.loginType;
      user.updatedAt = new Date();

      await user.save();
    } else {
      logger.info(`Creating new user from Google authentication: ${email}`);

      const generatedReferralCode = Math.random()
        .toString(36)
        .substring(2, 8)
        .toUpperCase();

      // Create a new user
      user = new User({
        uid,
        email,
        firstName: firstName || "",
        lastName: lastName || "",
        phoneNumber: phoneNumber || "",
        profileImage: photoURL || "",
        referralCode: generatedReferralCode,
        loginType: "google",
        authMethod: "google",
        kycStatus: "not_submitted",
        role: "user",
        status: "active",
        emailVerified: true,
        balance: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await user.save();
    }

    // Generate a JWT token
    const token = jwt.sign(
      { id: user._id, email: user.email, role: user.role },
      config.auth.jwtSecret,
      { expiresIn: config.auth.jwtExpiry },
    );

    // Log the login activity
    const loginActivity = new LoginActivity({
      userId: user._id,
      ipAddress: req.ip,
      device: req.headers["user-agent"],
      loginType: "google",
      successful: true,
      timestamp: new Date(),
    });
    await loginActivity.save();

    res.status(200).json({
      success: true,
      message: "Google authentication successful",
      token,
      user: {
        id: user._id,
        uid: user.uid,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        profileImage: user.profileImage,
        role: user.role,
        balance: user.balance,
        bonusBalance: user.bonusBalance || 0,
        referralCode: user.referralCode,
        kycStatus: user.kycStatus,
        createdAt: user.createdAt,
      },
    });
  } catch (error) {
    logger.error("Error in Google authentication:", error);
    next(error);
  }
};
