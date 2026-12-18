import type { NextFunction, Request, Response } from "express";
import mongoose from "mongoose";
import Razorpay from "razorpay";
import crypto from "crypto";
import { asyncHandler } from "../utils/AsyncHandler.js";
import { Experience } from "../models/experience.model.js";
import { Booking } from "../models/booking.model.js";
import { Notification } from "../models/notification.model.js";
import { Review } from "../models/review.model.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { ApiError } from "../utils/ApiError.js";
import { User } from "../models/user.model.js";
import {
  CreateOrderSchema,
  ExperienceSchema,
  ValidatePaymentSchema,
} from "../utils/validation.js";
import { cleanupTempFile, destroy, upload } from "../utils/cloudinary.js";
import { Admin } from "../models/admin.model.js";
import { config } from "../config/index.js";
import {
  getOrEnrichExperience,
  invalidateExperienceEnrichmentCache,
  isValidImageUrl,
} from "../services/placeMediaService.js";

const SERVICE_FEE = 59;

interface ICode {
  code: string;
  offerPercent: number;
}

const escapeRegex = (str: string): string =>
  str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const toDateKey = (value: Date | string): string => {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
};

const parseTimings = (raw: string): string[] => {
  return Array.from(
    new Set(
      raw
        .trim()
        .split(/[\s,]+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
    )
  );
};

const generateBookingRef = (): string => {
  const randomPart = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `BK-${Date.now().toString(36).toUpperCase().slice(-4)}${randomPart}`;
};

const createRazorpayClient = (): Razorpay => {
  if (!config.razorPayApiKeyId || !config.razorPayApiSecret) {
    throw new ApiError(503, "Payment gateway is not configured on the server");
  }
  return new Razorpay({
    key_id: config.razorPayApiKeyId,
    key_secret: config.razorPayApiSecret,
  });
};

const buildCategoryRegex = (category: string): RegExp | null => {
  const map: Record<string, string> = {
    nature: "mountain|trek|hike|nature|camp|hill|valley|forest|peak",
    water: "water|beach|kayak|surf|river|lake|boat|island|sea|cruise|raft",
    food: "food|culinary|dining|taste|street|cook|tea|coffee|wine|spice",
    culture: "culture|heritage|temple|palace|fort|museum|art|history|walk|tour",
    adventure: "adventure|sky|dive|paraglid|bungee|climb|safari|zip",
  };
  const pattern = map[category.toLowerCase()];
  return pattern ? new RegExp(pattern, "i") : null;
};

const createExperience = asyncHandler(async (req: Request, res: Response, _next: NextFunction) => {
  const picPath = req.file?.path;
  try {
    const {
      title,
      description,
      price,
      place,
      bookingData,
      offerCode,
      date,
      offerPercent,
      category,
      duration,
      maxGuests,
      model3dUrl,
      model3dAttribution,
      gallery,
    } = req.body;

    const admin = await Admin.findById(req.userId);
    if (!admin) {
      throw new ApiError(404, "Administrator not found");
    }

    if (
      !title ||
      !description ||
      price === undefined ||
      price === "" ||
      !place ||
      !bookingData ||
      !date
    ) {
      throw new ApiError(400, "All required experience fields must be provided");
    }

    const parsedPrice = Number(price);
    const validation = ExperienceSchema.safeParse({
      title,
      description,
      place,
      price: parsedPrice,
    });

    if (!validation.success) {
      throw new ApiError(
        400,
        validation.error.issues[0]?.message || "Invalid experience details"
      );
    }

    const newDate = new Date(date);
    if (Number.isNaN(newDate.getTime())) {
      throw new ApiError(400, "Invalid initial schedule date");
    }

    const bookings = parseTimings(String(bookingData));
    if (bookings.length === 0) {
      throw new ApiError(400, "Please provide at least one valid timing slot");
    }

    const bookingsData = [{ date: newDate, timings: bookings }];

    const offerCodes: ICode[] = [];
    if (offerCode && String(offerCode).trim()) {
      const pct = Number(offerPercent);
      if (Number.isNaN(pct) || pct < 1 || pct > 95) {
        throw new ApiError(400, "Offer discount percentage must be between 1 and 95");
      }
      offerCodes.push({
        code: String(offerCode).trim().toUpperCase(),
        offerPercent: Math.round(pct),
      });
    }

    if (!picPath) {
      throw new ApiError(400, "Cover photo is required");
    }

    const uploaded = await upload(picPath);
    if (!uploaded?.url) {
      throw new ApiError(502, "Image upload failed. Please try again.");
    }

    const parsedGallery = typeof gallery === "string"
      ? gallery
          .split(/[\s,\n]+/)
          .map((u) => u.trim())
          .filter((u) => isValidImageUrl(u))
      : [];

    const newExperience = await Experience.create({
      title: validation.data.title,
      description: validation.data.description,
      price: validation.data.price,
      place: validation.data.place,
      category: category ? String(category).trim().toLowerCase() : "adventure",
      duration: duration ? String(duration).trim() : "2 - 3 Hours",
      maxGuests: maxGuests ? Math.max(1, Number(maxGuests) || 10) : 10,
      pic: uploaded.url,
      gallery: parsedGallery,
      model3dUrl: model3dUrl && isValidImageUrl(String(model3dUrl)) ? String(model3dUrl).trim() : "",
      model3dAttribution: model3dAttribution ? String(model3dAttribution).trim() : "",
      bookingsData,
      offerCodesData: offerCodes,
      adminId: admin._id,
      imageId: uploaded.publicId,
    });

    // Synchronously or non-blockingly enrich real coordinates & verified media
    void getOrEnrichExperience(newExperience._id.toString(), true);

    return res
      .status(201)
      .json(new ApiResponse(201, { newExperience }, "Experience created successfully"));
  } catch (err) {
    cleanupTempFile(picPath);
    throw err;
  }
});

const getAllExperiences = asyncHandler(async (_req: Request, res: Response, _next: NextFunction) => {
  const experiences = await Experience.find().sort({ createdAt: -1 });
  return res
    .status(200)
    .json(new ApiResponse(200, { experiences }, "All experiences fetched successfully"));
});

const getDetailsOfExperience = asyncHandler(async (req: Request, res: Response, _next: NextFunction) => {
  const { id } = req.params;
  if (!id || !mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid experience ID");
  }

  const experience = await Experience.findById(id);
  if (!experience) {
    throw new ApiError(404, "Experience not found");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { experience }, "Experience details fetched successfully"));
});

const getExperienceAvailability = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  if (!id || !mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid experience ID");
  }

  const experience = await Experience.findById(id).select("bookingsData alreadyBooked maxGuests");
  if (!experience) {
    throw new ApiError(404, "Experience not found");
  }

  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);

  const availableSlots = experience.bookingsData
    .filter((slot) => slot.date && slot.date >= todayStart && slot.timings.length > 0)
    .map((slot) => ({
      date: slot.date,
      dateKey: toDateKey(slot.date),
      timings: slot.timings,
    }));

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { availableSlots, maxGuests: experience.maxGuests || 10 },
        "Availability fetched successfully"
      )
    );
});

const validatePromo = asyncHandler(async (req: Request, res: Response, _next: NextFunction) => {
  const { experienceId, offerCode } = req.body;

  if (!experienceId || !mongoose.Types.ObjectId.isValid(String(experienceId))) {
    throw new ApiError(400, "Invalid experience ID");
  }
  const normalizedCode = String(offerCode || "").trim().toUpperCase();
  if (!normalizedCode) {
    throw new ApiError(400, "Promo code is required");
  }

  const experience = await Experience.findById(experienceId);
  if (!experience) {
    throw new ApiError(404, "Experience not found");
  }

  const matchedOffer = experience.offerCodesData.find(
    (offer) => (offer.code || "").trim().toUpperCase() === normalizedCode
  );
  if (!matchedOffer) {
    throw new ApiError(404, "Invalid or expired promo code");
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        percentDiscount: matchedOffer.offerPercent,
        offerCode: matchedOffer.code,
        valid: true,
      },
      "Promo code is valid"
    )
  );
});

const getExperienceByPages = asyncHandler(async (req: Request, res: Response, _next: NextFunction) => {
  const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
  const limit = Math.min(
    50,
    Math.max(1, Number.parseInt(String(req.query.limit || "6"), 10) || 6)
  );
  const skip = (page - 1) * limit;

  const search = String(req.query.search || "").trim();
  const category = String(req.query.category || "all").trim().toLowerCase();
  const sortParam = String(req.query.sort || "newest");
  const minPrice = Number(req.query.minPrice);
  const maxPrice = Number(req.query.maxPrice);

  const filter: Record<string, unknown> = {};
  const andConditions: Record<string, unknown>[] = [];

  if (search) {
    const safeRegex = new RegExp(escapeRegex(search), "i");
    andConditions.push({
      $or: [{ title: safeRegex }, { description: safeRegex }, { place: safeRegex }],
    });
  }

  if (category && category !== "all" && category !== "trending") {
    const catRegex = buildCategoryRegex(category);
    if (catRegex) {
      andConditions.push({
        $or: [
          { category },
          { title: catRegex },
          { description: catRegex },
          { place: catRegex },
        ],
      });
    } else {
      andConditions.push({ category });
    }
  }

  if (!Number.isNaN(minPrice) && minPrice > 0) {
    andConditions.push({ price: { $gte: minPrice } });
  }
  if (!Number.isNaN(maxPrice) && maxPrice > 0) {
    andConditions.push({ price: { $lte: maxPrice } });
  }

  if (andConditions.length > 0) {
    filter.$and = andConditions;
  }

  const sortMap: Record<string, Record<string, 1 | -1>> = {
    newest: { createdAt: -1 },
    price_asc: { price: 1 },
    price_desc: { price: -1 },
  };
  const sortObj = sortMap[sortParam] || { createdAt: -1 };

  const [experiencesData, totalExperiences] = await Promise.all([
    Experience.find(filter).sort(sortObj).skip(skip).limit(limit),
    Experience.countDocuments(filter),
  ]);

  const hasMore = skip + experiencesData.length < totalExperiences;
  return res.status(200).json(
    new ApiResponse(
      200,
      {
        data: experiencesData,
        nextPage: hasMore ? page + 1 : undefined,
        total: totalExperiences,
        page,
        limit,
      },
      "Experiences fetched successfully"
    )
  );
});

const handlePayment = asyncHandler(async (req: Request, res: Response, _next: NextFunction) => {
  const parsed = CreateOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new ApiError(400, parsed.error.issues[0]?.message || "Invalid order details");
  }

  const { experienceId, date, timings, quantity, offerCode, guestName, guestEmail, guestPhone } =
    parsed.data;

  if (!mongoose.Types.ObjectId.isValid(experienceId)) {
    throw new ApiError(400, "Invalid experience ID");
  }

  const user = await User.findById(req.userId);
  if (!user) {
    throw new ApiError(401, "Invalid user session");
  }

  const experience = await Experience.findById(experienceId);
  if (!experience) {
    throw new ApiError(404, "Experience not found");
  }

  const targetDateKey = toDateKey(date);
  if (!targetDateKey) {
    throw new ApiError(400, "Invalid booking date");
  }

  const maxAllowedGuests = experience.maxGuests || 20;
  if (quantity > maxAllowedGuests) {
    throw new ApiError(400, `Maximum ${maxAllowedGuests} guests allowed per booking`);
  }

  const alreadyTaken = experience.alreadyBooked.some(
    (b) => toDateKey(b.date || "") === targetDateKey && b.timings === timings
  );
  if (alreadyTaken) {
    throw new ApiError(409, "Sorry, this date and time slot is already booked");
  }

  const matchingSlot = experience.bookingsData.find(
    (b) => toDateKey(b.date || "") === targetDateKey && b.timings.includes(timings)
  );
  if (!matchingSlot) {
    throw new ApiError(400, "Selected date or time slot is no longer available");
  }

  // Server-side price calculation (never trust client-sent amount)
  const unitPrice = experience.price;
  const subtotal = unitPrice * quantity;
  let discountAmount = 0;
  let appliedPromo = "";

  if (offerCode && offerCode.trim()) {
    const normalized = offerCode.trim().toUpperCase();
    const offer = experience.offerCodesData.find(
      (o) => (o.code || "").trim().toUpperCase() === normalized
    );
    if (!offer) {
      throw new ApiError(400, "Invalid promo code");
    }
    appliedPromo = offer.code || normalized;
    discountAmount = Math.round((subtotal * (offer.offerPercent || 0)) / 100);
  }

  const totalAmount = Math.max(1, subtotal - discountAmount + SERVICE_FEE);
  const amountInPaise = Math.round(totalAmount * 100);

  const razorpay = createRazorpayClient();
  const bookingRef = generateBookingRef();
  const receipt = `rcpt_${bookingRef}_${Date.now().toString(36)}`.slice(0, 40);

  const order = await razorpay.orders.create({
    amount: amountInPaise,
    currency: "INR",
    receipt,
    notes: {
      experienceId: experience._id.toString(),
      userId: user._id.toString(),
      dateKey: targetDateKey,
      timings,
      quantity: String(quantity),
      bookingRef,
    },
  });

  if (!order || !order.id) {
    throw new ApiError(502, "Failed to initiate payment order");
  }

  const booking = await Booking.create({
    bookingRef,
    user: user._id,
    experience: experience._id,
    guestName: guestName || user.username,
    guestEmail: guestEmail || user.email,
    guestPhone: guestPhone || user.phone || "",
    date: matchingSlot.date,
    dateKey: targetDateKey,
    timings,
    quantity,
    unitPrice,
    subtotal,
    discountAmount,
    serviceFee: SERVICE_FEE,
    totalAmount,
    promoCode: appliedPromo,
    paymentStatus: "pending",
    bookingStatus: "pending",
    razorpayOrderId: order.id,
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        order,
        bookingId: booking._id,
        bookingRef: booking.bookingRef,
        totalAmount,
      },
      "Payment order created successfully"
    )
  );
});

const validatePayment = asyncHandler(async (req: Request, res: Response, _next: NextFunction) => {
  const parsed = ValidatePaymentSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new ApiError(400, "Missing payment verification fields");
  }

  const { razorpay_payment_id, razorpay_order_id, razorpay_signature } = parsed.data;

  const booking = await Booking.findOne({
    razorpayOrderId: razorpay_order_id,
    user: req.userId,
  });

  if (!booking) {
    throw new ApiError(404, "Booking order not found for this user");
  }

  // Idempotent return if already confirmed for this order
  if (booking.paymentStatus === "paid" && booking.bookingStatus === "confirmed") {
    return res
      .status(200)
      .json(new ApiResponse(200, { success: true, booking }, "Payment already verified"));
  }

  // Prevent reusing a Razorpay payment ID across different orders
  const duplicatePayment = await Booking.findOne({
    razorpayPaymentId: razorpay_payment_id,
    _id: { $ne: booking._id },
  });
  if (duplicatePayment) {
    throw new ApiError(409, "Duplicate payment transaction detected");
  }

  const expectedDigest = crypto
    .createHmac("sha256", config.razorPayApiSecret)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest("hex");

  const expectedBuf = Buffer.from(expectedDigest, "utf8");
  const actualBuf = Buffer.from(razorpay_signature, "utf8");
  const isSignatureValid =
    expectedBuf.length === actualBuf.length &&
    crypto.timingSafeEqual(expectedBuf, actualBuf);

  if (!isSignatureValid) {
    booking.paymentStatus = "failed";
    booking.failureReason = "Payment signature verification failed";
    await booking.save();

    await Notification.create({
      user: booking.user,
      title: "Payment Verification Failed",
      message: `Payment verification failed for order ${booking.bookingRef}. Please try again.`,
      type: "payment_failed",
      bookingId: booking._id,
      experienceId: booking.experience,
    });

    throw new ApiError(400, "Payment verification failed: invalid signature");
  }

  // Find the matching slot subdocument first, then atomically reserve it
  const expDoc = await Experience.findById(booking.experience);
  if (!expDoc) {
    throw new ApiError(404, "Experience no longer exists");
  }

  const targetSlot = expDoc.bookingsData.find(
    (slot) => toDateKey(slot.date) === booking.dateKey && slot.timings.includes(booking.timings)
  );

  if (!targetSlot) {
    booking.paymentStatus = "failed";
    booking.failureReason = "Slot was booked by another guest before payment completed";
    await booking.save();
    throw new ApiError(409, "Selected slot was just booked by another user");
  }

  const reserved = await Experience.findOneAndUpdate(
    {
      _id: booking.experience,
      "bookingsData._id": targetSlot._id,
      "bookingsData.timings": booking.timings,
    },
    {
      $pull: { "bookingsData.$.timings": booking.timings },
      $push: {
        alreadyBooked: {
          date: booking.date,
          timings: booking.timings,
          user: booking.user,
          quantity: booking.quantity,
          bookingRef: booking.bookingRef,
        },
      },
    },
    { new: true }
  );

  if (!reserved) {
    booking.paymentStatus = "failed";
    booking.failureReason = "Slot reservation conflict";
    await booking.save();
    throw new ApiError(409, "Slot is no longer available due to a concurrent booking");
  }

  booking.paymentStatus = "paid";
  booking.bookingStatus = "confirmed";
  booking.razorpayPaymentId = razorpay_payment_id;
  booking.razorpaySignature = razorpay_signature;
  booking.failureReason = "";
  await booking.save();

  await Notification.create({
    user: booking.user,
    title: "Booking Confirmed!",
    message: `Your reservation ${booking.bookingRef} for ${expDoc.title} on ${booking.dateKey} at ${booking.timings} is confirmed.`,
    type: "booking_confirmed",
    bookingId: booking._id,
    experienceId: booking.experience,
  });

  const populatedBooking = await Booking.findById(booking._id).populate(
    "experience",
    "title place price pic duration"
  );

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { success: true, booking: populatedBooking || booking },
        "Payment verified and booking confirmed"
      )
    );
});

const recordPaymentFailure = asyncHandler(async (req: Request, res: Response) => {
  const { razorpay_order_id, reason } = req.body;
  if (!razorpay_order_id) {
    return res.status(200).json(new ApiResponse(200, { recorded: false }, "No order ID"));
  }

  const booking = await Booking.findOne({
    razorpayOrderId: String(razorpay_order_id),
    user: req.userId,
  });

  if (booking && booking.bookingStatus === "pending") {
    booking.paymentStatus = "failed";
    booking.failureReason = String(reason || "Payment cancelled or failed").slice(0, 300);
    await booking.save();

    await Notification.create({
      user: booking.user,
      title: "Payment Incomplete",
      message: `Your payment for booking ${booking.bookingRef} did not complete (${booking.failureReason}).`,
      type: "payment_failed",
      bookingId: booking._id,
      experienceId: booking.experience,
    });
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { recorded: true }, "Payment failure recorded"));
});

// Retained for backward compatibility; strictly requires a verified paid Booking
const creatBookings = asyncHandler(async (req: Request, res: Response, _next: NextFunction) => {
  const { bookingId, razorpay_order_id } = req.body;

  if (!bookingId && !razorpay_order_id) {
    throw new ApiError(400, "Verified payment order is required to confirm a booking");
  }

  const query: Record<string, unknown> = { user: req.userId };
  if (bookingId && mongoose.Types.ObjectId.isValid(String(bookingId))) {
    query._id = bookingId;
  } else if (razorpay_order_id) {
    query.razorpayOrderId = String(razorpay_order_id);
  }

  const booking = await Booking.findOne(query);
  if (!booking) {
    throw new ApiError(404, "Booking not found");
  }

  if (booking.paymentStatus !== "paid" || booking.bookingStatus !== "confirmed") {
    throw new ApiError(402, "Payment must be verified before booking confirmation");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { success: true, booking }, "Booking confirmed"));
});

const searchExperiences = asyncHandler(async (req: Request, res: Response, _next: NextFunction) => {
  const searchVal = String(req.query.search || "").trim();
  const category = String(req.query.category || "all").trim().toLowerCase();
  const minPrice = Number(req.query.minPrice);
  const maxPrice = Number(req.query.maxPrice);

  if (!searchVal && (category === "all" || !category) && Number.isNaN(minPrice) && Number.isNaN(maxPrice)) {
    throw new ApiError(400, "Search value or filter is required");
  }

  const andConditions: Record<string, unknown>[] = [];
  if (searchVal) {
    const safeRegex = new RegExp(escapeRegex(searchVal), "i");
    andConditions.push({
      $or: [
        { title: safeRegex },
        { description: safeRegex },
        { place: safeRegex },
        { category: safeRegex },
      ],
    });
  }

  if (category && category !== "all" && category !== "trending") {
    const catRegex = buildCategoryRegex(category);
    if (catRegex) {
      andConditions.push({
        $or: [{ category }, { title: catRegex }, { description: catRegex }, { place: catRegex }],
      });
    } else {
      andConditions.push({ category });
    }
  }

  if (!Number.isNaN(minPrice) && minPrice > 0) {
    andConditions.push({ price: { $gte: minPrice } });
  }
  if (!Number.isNaN(maxPrice) && maxPrice > 0) {
    andConditions.push({ price: { $lte: maxPrice } });
  }

  const sortParam = String(req.query.sort || "newest");
  const sortMap: Record<string, Record<string, 1 | -1>> = {
    newest: { createdAt: -1 },
    price_asc: { price: 1 },
    price_desc: { price: -1 },
    rating_desc: { averageRating: -1, reviewCount: -1 },
  };
  const sortObj = sortMap[sortParam] || { createdAt: -1 };

  const filter = andConditions.length > 0 ? { $and: andConditions } : {};
  const experiences = await Experience.find(filter).sort(sortObj);

  return res
    .status(200)
    .json(new ApiResponse(200, { experiences }, "Matching experiences fetched"));
});

const getExperienceReviews = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  if (!id || !mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid experience ID");
  }

  const ratingParam = Number(req.query.rating);
  const verifiedOnly = String(req.query.verifiedOnly || "").toLowerCase() === "true";
  const withCommentsOnly = String(req.query.withCommentsOnly || "").toLowerCase() === "true";
  const search = String(req.query.search || "").trim().slice(0, 100);
  const sort = String(req.query.sort || "newest").toLowerCase();

  const filter: Record<string, unknown> = { experience: id };
  if (!Number.isNaN(ratingParam) && ratingParam >= 1 && ratingParam <= 5) {
    filter.rating = Math.round(ratingParam);
  }
  if (verifiedOnly) {
    filter.verifiedBooking = true;
  }
  if (withCommentsOnly) {
    filter.comment = { $regex: /\S/ };
  }
  if (search) {
    filter.comment = { $regex: escapeRegex(search), $options: "i" };
  }

  let sortOption: Record<string, 1 | -1> = { createdAt: -1 };
  if (sort === "oldest") {
    sortOption = { createdAt: 1 };
  } else if (sort === "highest") {
    sortOption = { rating: -1, createdAt: -1 };
  } else if (sort === "lowest") {
    sortOption = { rating: 1, createdAt: -1 };
  }

  const [experience, reviews, allMeta] = await Promise.all([
    Experience.findById(id).select("averageRating reviewCount"),
    Review.find(filter)
      .populate("user", "username")
      .sort(sortOption)
      .limit(100),
    Review.find({ experience: id }).select("rating comment verifiedBooking").lean(),
  ]);

  if (!experience) {
    throw new ApiError(404, "Experience not found");
  }

  const ratingCounts: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let verifiedCount = 0;
  let withCommentsCount = 0;
  for (const r of allMeta) {
    const bucket = Math.min(5, Math.max(1, Math.round(Number(r.rating) || 5)));
    ratingCounts[bucket] = (ratingCounts[bucket] || 0) + 1;
    if (r.verifiedBooking) verifiedCount += 1;
    if (typeof r.comment === "string" && r.comment.trim().length > 0) withCommentsCount += 1;
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        reviews,
        averageRating: experience.averageRating || 0,
        reviewCount: experience.reviewCount || 0,
        ratingCounts,
        verifiedCount,
        withCommentsCount,
      },
      "Reviews fetched successfully"
    )
  );
});

const addOrUpdateReview = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const rating = Number(req.body?.rating);
  const comment = String(req.body?.comment || "").trim().slice(0, 1000);

  if (!id || !mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid experience ID");
  }
  if (Number.isNaN(rating) || rating < 1 || rating > 5) {
    throw new ApiError(400, "Rating must be between 1 and 5");
  }

  const experience = await Experience.findById(id);
  if (!experience) {
    throw new ApiError(404, "Experience not found");
  }

  const hasConfirmedBooking = Boolean(
    await Booking.exists({
      user: req.userId,
      experience: id,
      bookingStatus: "confirmed",
    })
  );

  const review = await Review.findOneAndUpdate(
    { user: req.userId, experience: id },
    {
      rating: Math.round(rating),
      comment,
      verifiedBooking: hasConfirmedBooking,
    },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  ).populate("user", "username");

  const stats = await Review.aggregate([
    { $match: { experience: experience._id } },
    {
      $group: {
        _id: "$experience",
        avgRating: { $avg: "$rating" },
        count: { $sum: 1 },
      },
    },
  ]);

  const avgRating = stats[0] ? Math.round(stats[0].avgRating * 10) / 10 : Math.round(rating);
  const reviewCount = stats[0] ? stats[0].count : 1;

  experience.averageRating = avgRating;
  experience.reviewCount = reviewCount;
  await experience.save();

  return res.status(200).json(
    new ApiResponse(
      200,
      { review, averageRating: avgRating, reviewCount },
      "Review submitted successfully"
    )
  );
});

const getRelatedExperiences = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  if (!id || !mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid experience ID");
  }

  const current = await Experience.findById(id).select("category place");
  if (!current) {
    throw new ApiError(404, "Experience not found");
  }

  const placeKeyword = (current.place || "").split(",")[0]?.trim();
  const orConds: Record<string, unknown>[] = [];
  if (current.category) orConds.push({ category: current.category });
  if (placeKeyword) orConds.push({ place: new RegExp(escapeRegex(placeKeyword), "i") });

  let related = await Experience.find({
    _id: { $ne: current._id },
    ...(orConds.length > 0 ? { $or: orConds } : {}),
  })
    .sort({ averageRating: -1, createdAt: -1 })
    .limit(4);

  if (related.length < 4) {
    const excludeIds = [current._id, ...related.map((r) => r._id)];
    const extra = await Experience.find({ _id: { $nin: excludeIds } })
      .sort({ averageRating: -1, createdAt: -1 })
      .limit(4 - related.length);
    related = [...related, ...extra];
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { experiences: related }, "Related experiences fetched"));
});

const getPersonalizedRecommendations = asyncHandler(async (req: Request, res: Response) => {
  const userId = req.userId;

  if (!userId) {
    const popular = await Experience.find()
      .sort({ averageRating: -1, reviewCount: -1, createdAt: -1 })
      .limit(4);
    return res
      .status(200)
      .json(new ApiResponse(200, { experiences: popular, personalized: false }, "Top experiences fetched"));
  }

  const [user, bookings] = await Promise.all([
    User.findById(userId)
      .select("savedExperiences recentlyViewed")
      .populate("savedExperiences", "category")
      .populate("recentlyViewed.experience", "category"),
    Booking.find({ user: userId }).populate("experience", "category"),
  ]);

  const categories = new Set<string>();
  const bookedIds = new Set<string>();

  bookings.forEach((b) => {
    const exp = b.experience as unknown as { _id?: mongoose.Types.ObjectId; category?: string } | null;
    if (exp?._id) bookedIds.add(exp._id.toString());
    if (exp?.category) categories.add(exp.category);
  });

  if (user) {
    (user.savedExperiences || []).forEach((s) => {
      const exp = s as unknown as { category?: string };
      if (exp?.category) categories.add(exp.category);
    });
    (user.recentlyViewed || []).forEach((rv) => {
      const exp = rv.experience as unknown as { category?: string } | null;
      if (exp?.category) categories.add(exp.category);
    });
  }

  const filter: Record<string, unknown> = {};
  if (bookedIds.size > 0) filter._id = { $nin: Array.from(bookedIds) };
  if (categories.size > 0) filter.category = { $in: Array.from(categories) };

  let recs = await Experience.find(filter)
    .sort({ averageRating: -1, createdAt: -1 })
    .limit(4);

  if (recs.length < 4) {
    const exclude = new Set(recs.map((r) => r._id.toString()));
    const extra = await Experience.find({ _id: { $nin: Array.from(exclude) } })
      .sort({ averageRating: -1, createdAt: -1 })
      .limit(4 - recs.length);
    recs = [...recs, ...extra];
  }

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { experiences: recs, personalized: categories.size > 0 },
        "Recommendations fetched"
      )
    );
});

const getExperienceEnrichment = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  if (!id || !mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid experience ID");
  }
  const forceRefresh = req.query.refresh === "true";
  const enrichment = await getOrEnrichExperience(id, forceRefresh);
  if (!enrichment) {
    throw new ApiError(404, "Experience not found");
  }
  return res
    .status(200)
    .json(new ApiResponse(200, enrichment, "Experience location and verified media fetched"));
});

const getMapLocations = asyncHandler(async (_req: Request, res: Response) => {
  const experiences = await Experience.find()
    .select("title place price category pic averageRating reviewCount locationMeta")
    .sort({ createdAt: -1 });

  const enriched = await Promise.all(
    experiences.map(async (exp) => {
      let loc: Record<string, unknown> | undefined = exp.locationMeta
        ? (exp.locationMeta as unknown as Record<string, unknown>)
        : undefined;
      if (!loc || !loc.resolvedAt) {
        const result = await getOrEnrichExperience(exp._id.toString());
        if (result) {
          loc = {
            verified: result.location.verified,
            lat: result.location.lat ?? null,
            lon: result.location.lon ?? null,
            displayName: result.location.displayName,
            city: result.location.city,
            state: result.location.state,
            country: result.location.country,
            elevationMeters: result.location.elevationMeters ?? null,
            provider: result.location.provider,
            osmUrl: result.location.osmUrl,
            googleMapsUrl: result.location.googleMapsUrl,
            directionsUrl: result.location.directionsUrl,
            resolvedAt: result.location.resolvedAt ?? null,
          };
        }
      }

      return {
        _id: exp._id,
        title: exp.title,
        place: exp.place,
        price: exp.price,
        category: exp.category,
        pic: exp.pic,
        averageRating: exp.averageRating || 0,
        reviewCount: exp.reviewCount || 0,
        location: loc || { verified: false, displayName: exp.place },
      };
    })
  );

  return res
    .status(200)
    .json(new ApiResponse(200, { listings: enriched }, "Verified map locations fetched"));
});

const deleteExperience = asyncHandler(async (req: Request, res: Response, _next: NextFunction) => {
  const { _id } = req.params;
  if (!_id || !mongoose.Types.ObjectId.isValid(_id)) {
    throw new ApiError(400, "Invalid experience ID");
  }

  const experience = await Experience.findById(_id);
  if (!experience) {
    throw new ApiError(404, "Experience not found");
  }

  if (experience.imageId) {
    await destroy(experience.imageId);
  }

  await Experience.findByIdAndDelete(experience._id);
  return res
    .status(200)
    .json(new ApiResponse(200, { success: true }, "Experience deleted successfully"));
});

const updateExperience = asyncHandler(async (req: Request, res: Response, _next: NextFunction) => {
  const picPath = req.file?.path;
  try {
    const { _id } = req.params;
    if (!_id || !mongoose.Types.ObjectId.isValid(_id)) {
      throw new ApiError(400, "Invalid experience ID");
    }

    const {
      title,
      description,
      price,
      place,
      bookingData,
      offerCode,
      date,
      offerPercent,
      category,
      duration,
      maxGuests,
      removeOfferCode,
      model3dUrl,
      model3dAttribution,
      gallery,
    } = req.body;

    const experience = await Experience.findById(_id);
    if (!experience) {
      throw new ApiError(404, "Experience not found");
    }

    let needsLocationRefresh = false;

    if (title && String(title).trim()) {
      if (experience.title !== String(title).trim()) needsLocationRefresh = true;
      experience.title = String(title).trim();
    }
    if (description && String(description).trim()) {
      experience.description = String(description).trim();
    }
    if (price !== undefined && price !== "" && Number(price) >= 0) {
      const parsedPrice = Number(price);
      if (Number.isNaN(parsedPrice)) {
        throw new ApiError(400, "Invalid price value");
      }
      experience.price = parsedPrice;
    }
    if (place && String(place).trim()) {
      if (experience.place !== String(place).trim()) needsLocationRefresh = true;
      experience.place = String(place).trim();
    }
    if (category && String(category).trim()) {
      experience.category = String(category).trim().toLowerCase();
    }
    if (duration && String(duration).trim()) {
      experience.duration = String(duration).trim();
    }
    if (maxGuests !== undefined && maxGuests !== "" && Number(maxGuests) >= 1) {
      experience.maxGuests = Math.max(1, Number(maxGuests));
    }
    if (model3dUrl !== undefined) {
      const cleanedModel = String(model3dUrl).trim();
      experience.model3dUrl = cleanedModel && isValidImageUrl(cleanedModel) ? cleanedModel : "";
      needsLocationRefresh = true;
    }
    if (model3dAttribution !== undefined) {
      experience.model3dAttribution = String(model3dAttribution).trim();
    }
    if (typeof gallery === "string") {
      experience.gallery = gallery
        .split(/[\s,\n]+/)
        .map((u) => u.trim())
        .filter((u) => isValidImageUrl(u));
      needsLocationRefresh = true;
    }

    if (date && bookingData && String(bookingData).trim()) {
      const newDate = new Date(date);
      if (Number.isNaN(newDate.getTime())) {
        throw new ApiError(400, "Invalid schedule date");
      }
      const newTimings = parseTimings(String(bookingData));
      const newDateKey = toDateKey(newDate);
      const existingSlot = experience.bookingsData.find(
        (slot) => toDateKey(slot.date) === newDateKey
      );
      if (existingSlot) {
        for (const t of newTimings) {
          if (!existingSlot.timings.includes(t)) {
            existingSlot.timings.push(t);
          }
        }
      } else {
        experience.bookingsData.push({
          date: newDate,
          timings: newTimings,
        });
      }
    }

    if (removeOfferCode && String(removeOfferCode).trim()) {
      const target = String(removeOfferCode).trim().toUpperCase();
      experience.offerCodesData.pull({ code: target });
    }

    if (offerCode && String(offerCode).trim() && offerPercent !== undefined && offerPercent !== "") {
      const normalizedCode = String(offerCode).trim().toUpperCase();
      const pct = Number(offerPercent);
      if (Number.isNaN(pct) || pct < 1 || pct > 95) {
        throw new ApiError(400, "Offer percent must be between 1 and 95");
      }
      const existingOffer = experience.offerCodesData.find(
        (o) => (o.code || "").toUpperCase() === normalizedCode
      );
      if (existingOffer) {
        existingOffer.offerPercent = Math.round(pct);
      } else {
        experience.offerCodesData.push({
          code: normalizedCode,
          offerPercent: Math.round(pct),
        });
      }
    }

    if (picPath) {
      const uploaded = await upload(picPath);
      if (!uploaded?.url) {
        throw new ApiError(502, "Failed to upload updated cover photo");
      }
      const oldImageId = experience.imageId;
      experience.pic = uploaded.url;
      experience.imageId = uploaded.publicId;
      needsLocationRefresh = true;
      if (oldImageId) {
        await destroy(oldImageId);
      }
    }

    await experience.save();
    invalidateExperienceEnrichmentCache(_id);
    if (needsLocationRefresh) {
      void getOrEnrichExperience(_id, true);
    }

    return res
      .status(200)
      .json(new ApiResponse(200, { success: true, experience }, "Experience updated successfully"));
  } catch (err) {
    cleanupTempFile(picPath);
    throw err;
  }
});

export {
  createExperience,
  getAllExperiences,
  getDetailsOfExperience,
  getExperienceAvailability,
  creatBookings,
  validatePromo,
  getExperienceByPages,
  handlePayment,
  validatePayment,
  recordPaymentFailure,
  searchExperiences,
  getExperienceReviews,
  addOrUpdateReview,
  getRelatedExperiences,
  getPersonalizedRecommendations,
  getExperienceEnrichment,
  getMapLocations,
  deleteExperience,
  updateExperience,
};
