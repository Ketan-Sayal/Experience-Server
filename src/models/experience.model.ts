import mongoose from "mongoose";

const bookingsSchema = new mongoose.Schema({
  date: {
    type: Date,
    required: true,
  },
  timings: [
    {
      type: String,
      default: [],
    },
  ],
});

const bookedSchema = new mongoose.Schema({
  date: Date,
  timings: {
    type: String,
  },
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
  },
  quantity: {
    type: Number,
    default: 1,
  },
  bookingRef: {
    type: String,
  },
});

const verifiedMediaSchema = new mongoose.Schema(
  {
    url: { type: String, required: true },
    thumbnailUrl: { type: String, default: "" },
    title: { type: String, default: "" },
    source: { type: String, required: true },
    attribution: { type: String, default: "" },
    license: { type: String, default: "" },
    sourceUrl: { type: String, default: "" },
    isExactMatch: { type: Boolean, default: true },
  },
  { _id: false }
);

const nearbyPlaceSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    category: {
      type: String,
      enum: ["attraction", "dining", "facility"],
      required: true,
    },
    subType: { type: String, default: "" },
    lat: { type: Number, required: true },
    lon: { type: Number, required: true },
    distanceMeters: { type: Number, default: 0 },
    source: { type: String, default: "OpenStreetMap / Wikipedia" },
    sourceUrl: { type: String, default: "" },
  },
  { _id: false }
);

const locationMetaSchema = new mongoose.Schema(
  {
    verified: { type: Boolean, default: false },
    lat: { type: Number },
    lon: { type: Number },
    displayName: { type: String, default: "" },
    city: { type: String, default: "" },
    state: { type: String, default: "" },
    country: { type: String, default: "" },
    elevationMeters: { type: Number },
    provider: { type: String, default: "" },
    osmUrl: { type: String, default: "" },
    googleMapsUrl: { type: String, default: "" },
    directionsUrl: { type: String, default: "" },
    resolvedAt: { type: Date },
  },
  { _id: false }
);

const OfferCodeSchema = new mongoose.Schema({
  code: {
    type: String,
    trim: true,
    uppercase: true,
  },
  offerPercent: {
    type: Number,
    min: 1,
    max: 95,
  },
});

const experienceSchema = new mongoose.Schema(
  {
    adminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
    },
    title: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
    },
    place: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    price: {
      type: Number,
      required: true,
      min: 0,
      index: true,
    },
    category: {
      type: String,
      trim: true,
      lowercase: true,
      default: "adventure",
      index: true,
    },
    duration: {
      type: String,
      trim: true,
      default: "2 - 3 Hours",
    },
    maxGuests: {
      type: Number,
      min: 1,
      default: 10,
    },
    bookingsData: {
      type: [bookingsSchema],
      default: [],
    },
    offerCodesData: {
      type: [OfferCodeSchema],
      default: [],
    },
    alreadyBooked: {
      type: [bookedSchema],
      default: [],
    },
    pic: {
      type: String,
      required: true,
    },
    gallery: {
      type: [String],
      default: [],
    },
    model3dUrl: {
      type: String,
      trim: true,
      default: "",
    },
    model3dAttribution: {
      type: String,
      trim: true,
      default: "",
    },
    locationMeta: {
      type: locationMetaSchema,
      default: undefined,
    },
    verifiedMedia: {
      type: [verifiedMediaSchema],
      default: [],
    },
    nearbyPlaces: {
      type: [nearbyPlaceSchema],
      default: [],
    },
    enrichmentSyncedAt: {
      type: Date,
    },
    averageRating: {
      type: Number,
      default: 0,
      min: 0,
      max: 5,
    },
    reviewCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    imageId: String,
  },
  { timestamps: true }
);

experienceSchema.index({ title: "text", description: "text", place: "text" });

const Experience = mongoose.model("Experience", experienceSchema);

export { Experience };
