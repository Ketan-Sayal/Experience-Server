import type { NextFunction, Request, Response } from "express";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { asyncHandler } from "../utils/AsyncHandler.js";
import {
  ChangePasswordSchema,
  UpdateProfileSchema,
  UserSigninSchema,
  UserSignupSchema,
} from "../utils/validation.js";
import { User } from "../models/user.model.js";
import { config } from "../config/index.js";
import { Experience } from "../models/experience.model.js";
import { Booking } from "../models/booking.model.js";
import { Notification } from "../models/notification.model.js";

const getCookieOptions = () => {
  const isProd = config.nodeEnv === "production";
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: (isProd ? "none" : "lax") as "none" | "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000,
  };
};

const signUserToken = (userId: string) =>
  jwt.sign({ id: userId, role: "user" }, config.jwtTokenSecret, {
    expiresIn: "7d",
  });

const signup = asyncHandler(async (req: Request, res: Response, _next: NextFunction) => {
  const parsed = UserSignupSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || "Invalid signup details";
    throw new ApiError(400, firstIssue, parsed.error.issues);
  }

  const { username, email, password } = parsed.data;
  const existingUser = await User.findOne({ email });
  if (existingUser) {
    throw new ApiError(409, "An account with this email already exists");
  }

  const newUser = await User.create({
    username,
    email,
    password,
  });

  const sendUser = await User.findById(newUser._id).select("-password");
  const token = signUserToken(newUser._id.toString());

  await Notification.create({
    user: newUser._id,
    title: "Welcome to BookIt!",
    message: "Your account is ready. Explore curated local experiences and book with instant confirmation.",
    type: "system",
  });

  return res
    .status(201)
    .cookie("Authorization_token", token, getCookieOptions())
    .json(new ApiResponse(201, { user: sendUser, token }, "User created successfully"));
});

const signin = asyncHandler(async (req: Request, res: Response, _next: NextFunction) => {
  const parsed = UserSigninSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || "Invalid email or password";
    throw new ApiError(400, firstIssue, parsed.error.issues);
  }

  const { email, password } = parsed.data;
  const existingUser = await User.findOne({ email });
  if (!existingUser) {
    throw new ApiError(401, "Invalid email or password");
  }

  const isPasswordCorrect = await bcrypt.compare(password, existingUser.password);
  if (!isPasswordCorrect) {
    throw new ApiError(401, "Invalid email or password");
  }

  const sendUser = await User.findById(existingUser._id).select("-password");
  const token = signUserToken(existingUser._id.toString());

  return res
    .status(200)
    .cookie("Authorization_token", token, getCookieOptions())
    .json(new ApiResponse(200, { user: sendUser, token }, "User logged in successfully"));
});

const signout = asyncHandler(async (_req: Request, res: Response) => {
  return res
    .status(200)
    .clearCookie("Authorization_token", getCookieOptions())
    .json(new ApiResponse(200, { success: true }, "Logged out successfully"));
});

const getUserData = asyncHandler(async (req: Request, res: Response, _next: NextFunction) => {
  const userId = req.userId;
  const user = await User.findById(userId).select("-password");

  if (!user) throw new ApiError(404, "User not found");

  const [totalBookings, confirmedBookings, unreadNotifications] = await Promise.all([
    Booking.countDocuments({ user: userId }),
    Booking.countDocuments({ user: userId, bookingStatus: "confirmed" }),
    Notification.countDocuments({ user: userId, isRead: false }),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        user,
        stats: { totalBookings, confirmedBookings, unreadNotifications },
      },
      "User data fetched successfully"
    )
  );
});

const updateUserProfile = asyncHandler(async (req: Request, res: Response) => {
  const parsed = UpdateProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new ApiError(400, parsed.error.issues[0]?.message || "Invalid profile details");
  }

  const user = await User.findById(req.userId);
  if (!user) {
    throw new ApiError(404, "User not found");
  }

  if (parsed.data.username !== undefined) user.username = parsed.data.username;
  if (parsed.data.phone !== undefined) user.phone = parsed.data.phone;
  if (parsed.data.bio !== undefined) user.bio = parsed.data.bio;

  await user.save();
  const updatedUser = await User.findById(user._id).select("-password");

  return res
    .status(200)
    .json(new ApiResponse(200, { user: updatedUser }, "Profile updated successfully"));
});

const changeUserPassword = asyncHandler(async (req: Request, res: Response) => {
  const parsed = ChangePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new ApiError(400, parsed.error.issues[0]?.message || "Invalid password input");
  }

  const user = await User.findById(req.userId);
  if (!user) {
    throw new ApiError(404, "User not found");
  }

  const isMatch = await bcrypt.compare(parsed.data.currentPassword, user.password);
  if (!isMatch) {
    throw new ApiError(400, "Current password is incorrect");
  }

  user.password = parsed.data.newPassword;
  await user.save();

  return res
    .status(200)
    .json(new ApiResponse(200, { success: true }, "Password updated successfully"));
});

const getUserPurchases = asyncHandler(async (req: Request, res: Response, _next: NextFunction) => {
  const userId = req.userId;
  const statusFilter = String(req.query.status || "all").toLowerCase();
  const search = String(req.query.search || "").trim().toLowerCase();
  const sort = String(req.query.sort || "newest");

  const query: Record<string, unknown> = { user: userId };
  if (statusFilter === "confirmed" || statusFilter === "pending" || statusFilter === "cancelled") {
    query.bookingStatus = statusFilter;
  } else if (statusFilter === "failed") {
    query.paymentStatus = "failed";
  }

  const sortOrder: Record<string, 1 | -1> =
    sort === "oldest"
      ? { createdAt: 1 }
      : sort === "amount_desc"
      ? { totalAmount: -1 }
      : sort === "amount_asc"
      ? { totalAmount: 1 }
      : { createdAt: -1 };

  const bookings = await Booking.find(query)
    .populate("experience", "title place price pic duration category")
    .sort(sortOrder);

  const filteredBookings = search
    ? bookings.filter((b) => {
        const exp = b.experience as unknown as { title?: string; place?: string } | null;
        return (
          b.bookingRef.toLowerCase().includes(search) ||
          (exp?.title || "").toLowerCase().includes(search) ||
          (exp?.place || "").toLowerCase().includes(search)
        );
      })
    : bookings;

  // Preserve legacy experiences field for backward compatibility
  const legacyExperiences = await Experience.find({
    "alreadyBooked.user": userId,
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        bookings: filteredBookings,
        experiences: legacyExperiences,
      },
      "User bookings fetched successfully"
    )
  );
});

const getBookingDetails = asyncHandler(async (req: Request, res: Response) => {
  const { bookingId } = req.params;
  const userId = req.userId;

  let booking: InstanceType<typeof Booking> | null = null;
  if (bookingId && mongoose.Types.ObjectId.isValid(bookingId)) {
    booking = await Booking.findOne({ _id: bookingId, user: userId }).populate(
      "experience",
      "title place price pic duration category description"
    );
  }
  if (!booking && bookingId) {
    booking = await Booking.findOne({ bookingRef: bookingId, user: userId }).populate(
      "experience",
      "title place price pic duration category description"
    );
  }

  if (!booking) {
    throw new ApiError(404, "Booking not found");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { booking }, "Booking details fetched successfully"));
});

const cancelUserBooking = asyncHandler(async (req: Request, res: Response) => {
  const { bookingId } = req.params;
  if (!bookingId || !mongoose.Types.ObjectId.isValid(bookingId)) {
    throw new ApiError(400, "Invalid booking ID");
  }

  const reason = String(req.body?.reason || "Cancelled by user").trim().slice(0, 300);

  const booking = await Booking.findOne({ _id: bookingId, user: req.userId });
  if (!booking) {
    throw new ApiError(404, "Booking not found");
  }

  if (booking.bookingStatus === "cancelled") {
    throw new ApiError(400, "Booking is already cancelled");
  }

  const wasConfirmed = booking.bookingStatus === "confirmed";
  booking.bookingStatus = "cancelled";
  booking.cancelledAt = new Date();
  booking.cancellationReason = reason;
  if (booking.paymentStatus === "paid") {
    booking.paymentStatus = "refunded";
  }
  await booking.save();

  // Restore timing slot on the Experience if this booking had reserved it
  if (wasConfirmed) {
    const exp = await Experience.findById(booking.experience);
    if (exp) {
      const slotIndex = exp.bookingsData.findIndex(
        (slot) => slot.date && new Date(slot.date).toISOString().slice(0, 10) === booking.dateKey
      );
      if (slotIndex !== -1 && exp.bookingsData[slotIndex]) {
        if (!exp.bookingsData[slotIndex].timings.includes(booking.timings)) {
          exp.bookingsData[slotIndex].timings.push(booking.timings);
        }
      } else {
        exp.bookingsData.push({
          date: booking.date,
          timings: [booking.timings],
        });
      }

      exp.alreadyBooked.pull({
        bookingRef: booking.bookingRef,
      });
      await exp.save();
    }
  }

  await Notification.create({
    user: req.userId!,
    title: "Booking Cancelled",
    message: `Booking ${booking.bookingRef} (${booking.dateKey} at ${booking.timings}) has been cancelled.${
      booking.paymentStatus === "refunded" ? " Refund initiated." : ""
    }`,
    type: "booking_cancelled",
    bookingId: booking._id,
    experienceId: booking.experience,
  });

  return res
    .status(200)
    .json(new ApiResponse(200, { booking }, "Booking cancelled successfully"));
});

const rescheduleUserBooking = asyncHandler(async (req: Request, res: Response) => {
  const { bookingId } = req.params;
  const { date, timings } = req.body;

  if (!bookingId || !mongoose.Types.ObjectId.isValid(bookingId)) {
    throw new ApiError(400, "Invalid booking ID");
  }
  if (!date || !timings || !String(timings).trim()) {
    throw new ApiError(400, "New date and time slot are required");
  }

  const booking = await Booking.findOne({ _id: bookingId, user: req.userId });
  if (!booking) {
    throw new ApiError(404, "Booking not found");
  }
  if (booking.bookingStatus !== "confirmed") {
    throw new ApiError(400, "Only confirmed bookings can be rescheduled");
  }

  const parsedDate = new Date(date);
  if (Number.isNaN(parsedDate.getTime())) {
    throw new ApiError(400, "Invalid new date");
  }
  const newDateKey = parsedDate.toISOString().slice(0, 10);
  const newTimings = String(timings).trim();

  if (newDateKey === booking.dateKey && newTimings === booking.timings) {
    throw new ApiError(400, "Please choose a different date or time slot");
  }

  const expDoc = await Experience.findById(booking.experience);
  if (!expDoc) {
    throw new ApiError(404, "Experience no longer exists");
  }

  const targetSlot = expDoc.bookingsData.find(
    (slot) =>
      slot.date &&
      new Date(slot.date).toISOString().slice(0, 10) === newDateKey &&
      slot.timings.includes(newTimings)
  );
  if (!targetSlot) {
    throw new ApiError(409, "Selected new date or time slot is not available");
  }

  // Atomically reserve the new slot first
  const reservedNew = await Experience.findOneAndUpdate(
    {
      _id: booking.experience,
      "bookingsData._id": targetSlot._id,
      "bookingsData.timings": newTimings,
    },
    {
      $pull: { "bookingsData.$.timings": newTimings },
      $push: {
        alreadyBooked: {
          date: targetSlot.date,
          timings: newTimings,
          user: booking.user,
          quantity: booking.quantity,
          bookingRef: booking.bookingRef,
        },
      },
    },
    { new: true }
  );

  if (!reservedNew) {
    throw new ApiError(409, "Selected slot was just booked by another user");
  }

  // Restore the previous slot
  const oldDateKey = booking.dateKey;
  const oldTimings = booking.timings;
  const oldSlotIdx = reservedNew.bookingsData.findIndex(
    (s) => s.date && new Date(s.date).toISOString().slice(0, 10) === oldDateKey
  );
  if (oldSlotIdx !== -1 && reservedNew.bookingsData[oldSlotIdx]) {
    if (!reservedNew.bookingsData[oldSlotIdx].timings.includes(oldTimings)) {
      reservedNew.bookingsData[oldSlotIdx].timings.push(oldTimings);
    }
  } else {
    reservedNew.bookingsData.push({
      date: booking.date,
      timings: [oldTimings],
    });
  }
  const bookedIdx = reservedNew.alreadyBooked.findIndex(
    (b) =>
      b.bookingRef === booking.bookingRef &&
      b.timings === oldTimings &&
      b.date &&
      new Date(b.date).toISOString().slice(0, 10) === oldDateKey
  );
  if (bookedIdx !== -1) {
    reservedNew.alreadyBooked.splice(bookedIdx, 1);
  }
  await reservedNew.save();

  booking.date = targetSlot.date;
  booking.dateKey = newDateKey;
  booking.timings = newTimings;
  await booking.save();

  await Notification.create({
    user: req.userId!,
    title: "Booking Rescheduled",
    message: `Booking ${booking.bookingRef} moved to ${newDateKey} at ${newTimings}.`,
    type: "booking_rescheduled",
    bookingId: booking._id,
    experienceId: booking.experience,
  });

  const populated = await Booking.findById(booking._id).populate(
    "experience",
    "title place price pic duration category"
  );

  return res
    .status(200)
    .json(new ApiResponse(200, { booking: populated || booking }, "Booking rescheduled successfully"));
});

const toggleSavedExperience = asyncHandler(async (req: Request, res: Response) => {
  const { experienceId } = req.params;
  if (!experienceId || !mongoose.Types.ObjectId.isValid(experienceId)) {
    throw new ApiError(400, "Invalid experience ID");
  }

  const [user, exp] = await Promise.all([
    User.findById(req.userId),
    Experience.findById(experienceId).select("_id"),
  ]);

  if (!user) throw new ApiError(404, "User not found");
  if (!exp) throw new ApiError(404, "Experience not found");

  const idx = user.savedExperiences.findIndex((id) => id.toString() === experienceId);
  let saved = false;
  if (idx !== -1) {
    user.savedExperiences.splice(idx, 1);
    saved = false;
  } else {
    user.savedExperiences.push(exp._id);
    saved = true;
  }
  await user.save();

  return res.status(200).json(
    new ApiResponse(
      200,
      { saved, savedExperiences: user.savedExperiences },
      saved ? "Added to saved experiences" : "Removed from saved experiences"
    )
  );
});

const getSavedExperiences = asyncHandler(async (req: Request, res: Response) => {
  const user = await User.findById(req.userId).populate("savedExperiences");
  if (!user) throw new ApiError(404, "User not found");

  return res
    .status(200)
    .json(new ApiResponse(200, { savedExperiences: user.savedExperiences || [] }, "Saved experiences fetched"));
});

const recordRecentlyViewed = asyncHandler(async (req: Request, res: Response) => {
  const { experienceId } = req.params;
  if (!experienceId || !mongoose.Types.ObjectId.isValid(experienceId)) {
    throw new ApiError(400, "Invalid experience ID");
  }

  const user = await User.findById(req.userId);
  if (!user) throw new ApiError(404, "User not found");

  const expExists = await Experience.exists({ _id: experienceId });
  if (!expExists) throw new ApiError(404, "Experience not found");

  const filtered = (user.recentlyViewed || [])
    .filter((entry) => entry.experience && entry.experience.toString() !== experienceId)
    .map((entry) => ({
      experience: entry.experience,
      viewedAt: entry.viewedAt,
    }));

  const nextViewed = [
    { experience: new mongoose.Types.ObjectId(experienceId), viewedAt: new Date() },
    ...filtered,
  ].slice(0, 8);

  user.set("recentlyViewed", nextViewed);
  await user.save();

  return res
    .status(200)
    .json(new ApiResponse(200, { recorded: true }, "View recorded"));
});

const getUserDashboard = asyncHandler(async (req: Request, res: Response) => {
  const userId = req.userId;
  const [user, bookings] = await Promise.all([
    User.findById(userId)
      .select("-password")
      .populate("savedExperiences")
      .populate("recentlyViewed.experience"),
    Booking.find({ user: userId })
      .populate("experience", "title place price pic duration category")
      .sort({ createdAt: -1 }),
  ]);

  if (!user) throw new ApiError(404, "User not found");

  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);

  const upcomingBookings = bookings.filter(
    (b) => b.bookingStatus === "confirmed" && new Date(b.date) >= todayStart
  );
  const previousBookings = bookings.filter(
    (b) => b.bookingStatus === "confirmed" && new Date(b.date) < todayStart
  );
  const cancelledBookings = bookings.filter((b) => b.bookingStatus === "cancelled");
  const paymentHistory = bookings.map((b) => ({
    _id: b._id,
    bookingRef: b.bookingRef,
    experience: b.experience,
    totalAmount: b.totalAmount,
    discountAmount: b.discountAmount,
    paymentStatus: b.paymentStatus,
    bookingStatus: b.bookingStatus,
    razorpayOrderId: b.razorpayOrderId || "",
    razorpayPaymentId: b.razorpayPaymentId || "",
    failureReason: b.failureReason || "",
    createdAt: b.createdAt,
  }));

  const totalSpent = bookings
    .filter((b) => b.paymentStatus === "paid" && b.bookingStatus === "confirmed")
    .reduce((sum, b) => sum + (b.totalAmount || 0), 0);

  // Compute personalized recommendations from user's bookings/saved/recent categories
  const preferredCategories = new Set<string>();
  const excludedIds = new Set<string>();
  bookings.forEach((b) => {
    const exp = b.experience as unknown as { _id?: mongoose.Types.ObjectId; category?: string } | null;
    if (exp?._id) excludedIds.add(exp._id.toString());
    if (exp?.category) preferredCategories.add(exp.category);
  });
  (user.savedExperiences || []).forEach((s) => {
    const exp = s as unknown as { _id?: mongoose.Types.ObjectId; category?: string };
    if (exp?._id) excludedIds.add(exp._id.toString());
    if (exp?.category) preferredCategories.add(exp.category);
  });

  const recFilter: Record<string, unknown> = {};
  if (excludedIds.size > 0) {
    recFilter._id = { $nin: Array.from(excludedIds) };
  }
  if (preferredCategories.size > 0) {
    recFilter.category = { $in: Array.from(preferredCategories) };
  }

  let recommendations = await Experience.find(recFilter)
    .sort({ averageRating: -1, createdAt: -1 })
    .limit(4);

  if (recommendations.length < 4) {
    const existingRecIds = new Set(recommendations.map((r) => r._id.toString()));
    const fallback = await Experience.find({
      _id: { $nin: Array.from(existingRecIds) },
    })
      .sort({ averageRating: -1, createdAt: -1 })
      .limit(4 - recommendations.length);
    recommendations = [...recommendations, ...fallback];
  }

  const recentlyViewed = (user.recentlyViewed || [])
    .map((rv) => rv.experience)
    .filter(Boolean);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        user,
        stats: {
          totalBookings: bookings.length,
          upcomingCount: upcomingBookings.length,
          previousCount: previousBookings.length,
          cancelledCount: cancelledBookings.length,
          savedCount: (user.savedExperiences || []).length,
          totalSpent,
        },
        upcomingBookings,
        previousBookings,
        cancelledBookings,
        paymentHistory,
        savedExperiences: user.savedExperiences || [],
        recentlyViewed,
        recommendations,
      },
      "User dashboard fetched successfully"
    )
  );
});

const getUserNotifications = asyncHandler(async (req: Request, res: Response) => {
  const userId = req.userId;

  // Generate upcoming booking reminders (within next 48 hours) once per booking
  const now = new Date();
  const in48Hours = new Date(now.getTime() + 48 * 60 * 60 * 1000);
  const soonBookings = await Booking.find({
    user: userId,
    bookingStatus: "confirmed",
    date: { $gte: new Date(now.setUTCHours(0, 0, 0, 0)), $lte: in48Hours },
  }).populate("experience", "title");

  for (const booking of soonBookings) {
    const alreadyReminded = await Notification.exists({
      user: userId,
      bookingId: booking._id,
      type: "booking_reminder",
    });
    if (!alreadyReminded) {
      const expTitle =
        (booking.experience as unknown as { title?: string } | null)?.title || "your experience";
      await Notification.create({
        user: userId!,
        title: "Upcoming Experience Reminder",
        message: `Reminder: ${expTitle} (${booking.bookingRef}) is scheduled for ${booking.dateKey} at ${booking.timings}.`,
        type: "booking_reminder",
        bookingId: booking._id,
        experienceId: booking.experience,
      });
    }
  }

  const [notifications, unreadCount] = await Promise.all([
    Notification.find({ user: userId }).sort({ createdAt: -1 }).limit(30),
    Notification.countDocuments({ user: userId, isRead: false }),
  ]);

  return res
    .status(200)
    .json(new ApiResponse(200, { notifications, unreadCount }, "Notifications fetched"));
});

const markNotificationRead = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  if (!id || !mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid notification ID");
  }

  const notification = await Notification.findOneAndUpdate(
    { _id: id, user: req.userId },
    { isRead: true },
    { new: true }
  );

  if (!notification) {
    throw new ApiError(404, "Notification not found");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { notification }, "Notification marked as read"));
});

const markAllNotificationsRead = asyncHandler(async (req: Request, res: Response) => {
  await Notification.updateMany({ user: req.userId, isRead: false }, { isRead: true });
  return res
    .status(200)
    .json(new ApiResponse(200, { success: true }, "All notifications marked as read"));
});

export {
  signup,
  signin,
  signout,
  getUserData,
  updateUserProfile,
  changeUserPassword,
  getUserPurchases,
  getBookingDetails,
  cancelUserBooking,
  rescheduleUserBooking,
  toggleSavedExperience,
  getSavedExperiences,
  recordRecentlyViewed,
  getUserDashboard,
  getUserNotifications,
  markNotificationRead,
  markAllNotificationsRead,
};
