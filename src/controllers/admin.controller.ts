import type { NextFunction, Request, Response } from "express";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";
import { Admin } from "../models/admin.model.js";
import { User } from "../models/user.model.js";
import { Experience } from "../models/experience.model.js";
import { Booking } from "../models/booking.model.js";
import { Notification } from "../models/notification.model.js";
import { ApiError } from "../utils/ApiError.js";
import { asyncHandler } from "../utils/AsyncHandler.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { UserSigninSchema, UserSignupSchema } from "../utils/validation.js";
import { config } from "../config/index.js";

const getAdminCookieOptions = () => {
  const isProd = config.nodeEnv === "production";
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: (isProd ? "none" : "lax") as "none" | "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000,
  };
};

const signAdminToken = (adminId: string) =>
  jwt.sign({ id: adminId, role: "admin" }, config.jwtAdminTokenSecret, {
    expiresIn: "7d",
  });

const signup = asyncHandler(async (req: Request, res: Response, _next: NextFunction) => {
  const usernameInput = req.body.username || req.body.Adminname;
  const parsed = UserSignupSchema.safeParse({
    username: usernameInput,
    email: req.body.email,
    password: req.body.password,
  });

  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || "Invalid admin credentials";
    throw new ApiError(400, firstIssue, parsed.error.issues);
  }

  const { username, email, password } = parsed.data;
  const existingAdmin = await Admin.findOne({ email });
  if (existingAdmin) {
    throw new ApiError(409, "An administrator with this email already exists");
  }

  const newAdmin = await Admin.create({
    username,
    email,
    password,
  });

  const sendAdmin = await Admin.findById(newAdmin._id).select("-password");
  const token = signAdminToken(newAdmin._id.toString());

  return res
    .status(201)
    .cookie("Authorization_Admin_token", token, getAdminCookieOptions())
    .json(
      new ApiResponse(
        201,
        {
          Admin: sendAdmin,
          admin: sendAdmin,
          token,
        },
        "Admin created successfully"
      )
    );
});

const signin = asyncHandler(async (req: Request, res: Response, _next: NextFunction) => {
  const parsed = UserSigninSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || "Invalid email or password";
    throw new ApiError(400, firstIssue, parsed.error.issues);
  }

  const { email, password } = parsed.data;
  const existingAdmin = await Admin.findOne({ email });
  if (!existingAdmin) {
    throw new ApiError(401, "Invalid administrator email or password");
  }

  let isPasswordValid = await bcrypt.compare(password, existingAdmin.password);
  // Gracefully upgrade legacy unhashed admin passwords on first successful login
  if (
    !isPasswordValid &&
    !existingAdmin.password.startsWith("$2") &&
    password === existingAdmin.password
  ) {
    existingAdmin.password = password;
    await existingAdmin.save();
    isPasswordValid = true;
  }

  if (!isPasswordValid) {
    throw new ApiError(401, "Invalid administrator email or password");
  }

  const sendAdmin = await Admin.findById(existingAdmin._id).select("-password");
  const token = signAdminToken(existingAdmin._id.toString());

  return res
    .status(200)
    .cookie("Authorization_Admin_token", token, getAdminCookieOptions())
    .json(
      new ApiResponse(
        200,
        { Admin: sendAdmin, admin: sendAdmin, token },
        "Admin logged in successfully"
      )
    );
});

const getAdmin = asyncHandler(async (req: Request, res: Response, _next: NextFunction) => {
  const adminId = req.userId;
  const admin = await Admin.findById(adminId).select("-password");

  if (!admin) throw new ApiError(404, "Admin not found");

  return res.status(200).json(new ApiResponse(200, { admin }, "Admin fetched successfully"));
});

const getAdminStats = asyncHandler(async (_req: Request, res: Response) => {
  const [
    totalExperiences,
    totalUsers,
    totalBookings,
    confirmedBookings,
    pendingBookings,
    cancelledBookings,
    failedBookings,
    revenueAgg,
    topExperiencesAgg,
  ] = await Promise.all([
    Experience.countDocuments(),
    User.countDocuments(),
    Booking.countDocuments(),
    Booking.countDocuments({ bookingStatus: "confirmed" }),
    Booking.countDocuments({ bookingStatus: "pending", paymentStatus: "pending" }),
    Booking.countDocuments({ bookingStatus: "cancelled" }),
    Booking.countDocuments({ paymentStatus: "failed" }),
    Booking.aggregate([
      { $match: { paymentStatus: "paid", bookingStatus: "confirmed" } },
      {
        $group: {
          _id: null,
          totalRevenue: { $sum: "$totalAmount" },
          totalGuests: { $sum: "$quantity" },
          avgOrderValue: { $avg: "$totalAmount" },
        },
      },
    ]),
    Booking.aggregate([
      { $match: { bookingStatus: "confirmed", paymentStatus: "paid" } },
      {
        $group: {
          _id: "$experience",
          revenue: { $sum: "$totalAmount" },
          bookingsCount: { $sum: 1 },
          guestsCount: { $sum: "$quantity" },
        },
      },
      { $sort: { revenue: -1 } },
      { $limit: 5 },
      {
        $lookup: {
          from: "experiences",
          localField: "_id",
          foreignField: "_id",
          as: "experience",
        },
      },
      { $unwind: { path: "$experience", preserveNullAndEmptyArrays: true } },
      {
        $project: {
          _id: 1,
          revenue: 1,
          bookingsCount: 1,
          guestsCount: 1,
          title: "$experience.title",
          place: "$experience.place",
          pic: "$experience.pic",
        },
      },
    ]),
  ]);

  const revenueSummary = revenueAgg[0] || {
    totalRevenue: 0,
    totalGuests: 0,
    avgOrderValue: 0,
  };

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        stats: {
          totalExperiences,
          totalUsers,
          totalBookings,
          confirmedBookings,
          pendingBookings,
          cancelledBookings,
          failedBookings,
          totalRevenue: revenueSummary.totalRevenue || 0,
          totalGuests: revenueSummary.totalGuests || 0,
          avgOrderValue: Math.round(revenueSummary.avgOrderValue || 0),
        },
        topExperiences: topExperiencesAgg,
      },
      "Admin analytics fetched successfully"
    )
  );
});

const getAllBookingsAdmin = asyncHandler(async (req: Request, res: Response) => {
  const status = String(req.query.status || "all").toLowerCase();
  const search = String(req.query.search || "").trim().toLowerCase();

  const query: Record<string, unknown> = {};
  if (status === "confirmed" || status === "pending" || status === "cancelled") {
    query.bookingStatus = status;
  } else if (status === "failed") {
    query.paymentStatus = "failed";
  }

  const bookings = await Booking.find(query)
    .populate("user", "username email phone")
    .populate("experience", "title place price pic")
    .sort({ createdAt: -1 })
    .limit(150);

  const filtered = search
    ? bookings.filter((b) => {
        const user = b.user as unknown as { username?: string; email?: string } | null;
        const exp = b.experience as unknown as { title?: string; place?: string } | null;
        return (
          b.bookingRef.toLowerCase().includes(search) ||
          b.guestName.toLowerCase().includes(search) ||
          b.guestEmail.toLowerCase().includes(search) ||
          (user?.username || "").toLowerCase().includes(search) ||
          (user?.email || "").toLowerCase().includes(search) ||
          (exp?.title || "").toLowerCase().includes(search)
        );
      })
    : bookings;

  return res
    .status(200)
    .json(new ApiResponse(200, { bookings: filtered }, "Bookings fetched successfully"));
});

const updateBookingStatusAdmin = asyncHandler(async (req: Request, res: Response) => {
  const { bookingId } = req.params;
  const { bookingStatus, reason } = req.body;

  if (!bookingId || !mongoose.Types.ObjectId.isValid(bookingId)) {
    throw new ApiError(400, "Invalid booking ID");
  }

  if (!["confirmed", "cancelled"].includes(bookingStatus)) {
    throw new ApiError(400, "Status must be either confirmed or cancelled");
  }

  const booking = await Booking.findById(bookingId);
  if (!booking) {
    throw new ApiError(404, "Booking not found");
  }

  const prevStatus = booking.bookingStatus;
  if (prevStatus === bookingStatus) {
    return res
      .status(200)
      .json(new ApiResponse(200, { booking }, "Booking status unchanged"));
  }

  booking.bookingStatus = bookingStatus;

  if (bookingStatus === "cancelled") {
    booking.cancelledAt = new Date();
    booking.cancellationReason = String(reason || "Cancelled by administrator").trim();
    if (booking.paymentStatus === "paid") {
      booking.paymentStatus = "refunded";
    }

    if (prevStatus === "confirmed") {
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
        exp.alreadyBooked.pull({ bookingRef: booking.bookingRef });
        await exp.save();
      }
    }

    await Notification.create({
      user: booking.user,
      title: "Booking Cancelled by Host",
      message: `Your booking ${booking.bookingRef} was cancelled by the administrator. Reason: ${booking.cancellationReason}`,
      type: "booking_cancelled",
      bookingId: booking._id,
      experienceId: booking.experience,
    });
  } else if (bookingStatus === "confirmed") {
    await Notification.create({
      user: booking.user,
      title: "Booking Confirmed",
      message: `Your booking ${booking.bookingRef} has been confirmed by the administrator.`,
      type: "booking_confirmed",
      bookingId: booking._id,
      experienceId: booking.experience,
    });
  }

  await booking.save();

  return res
    .status(200)
    .json(new ApiResponse(200, { booking }, "Booking status updated successfully"));
});

const getAllUsersAdmin = asyncHandler(async (_req: Request, res: Response) => {
  const [users, bookingStats] = await Promise.all([
    User.find().select("-password").sort({ createdAt: -1 }),
    Booking.aggregate([
      {
        $group: {
          _id: "$user",
          bookingsCount: { $sum: 1 },
          confirmedCount: {
            $sum: { $cond: [{ $eq: ["$bookingStatus", "confirmed"] }, 1, 0] },
          },
          totalSpent: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ["$paymentStatus", "paid"] },
                    { $eq: ["$bookingStatus", "confirmed"] },
                  ],
                },
                "$totalAmount",
                0,
              ],
            },
          },
        },
      },
    ]),
  ]);

  const statsMap = new Map<
    string,
    { bookingsCount: number; confirmedCount: number; totalSpent: number }
  >();
  for (const stat of bookingStats) {
    if (stat._id) {
      statsMap.set(String(stat._id), {
        bookingsCount: stat.bookingsCount,
        confirmedCount: stat.confirmedCount,
        totalSpent: stat.totalSpent,
      });
    }
  }

  const enrichedUsers = users.map((u) => {
    const stat = statsMap.get(u._id.toString()) || {
      bookingsCount: 0,
      confirmedCount: 0,
      totalSpent: 0,
    };
    return {
      ...u.toObject(),
      ...stat,
    };
  });

  return res
    .status(200)
    .json(new ApiResponse(200, { users: enrichedUsers }, "Users fetched successfully"));
});

export {
  signup,
  signin,
  getAdmin,
  getAdminStats,
  getAllBookingsAdmin,
  updateBookingStatusAdmin,
  getAllUsersAdmin,
};
