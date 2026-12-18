import z from "zod";

const UserSignupSchema = z.object({
  username: z.string().trim().min(2, "Username must be at least 2 characters").max(120),
  email: z.string().trim().toLowerCase().email("Please enter a valid email address"),
  password: z.string().min(6, "Password must be at least 6 characters").max(220),
});

const UserSigninSchema = z.object({
  email: z.string().trim().toLowerCase().email("Please enter a valid email address"),
  password: z.string().min(1, "Password is required").max(220),
});

const UpdateProfileSchema = z.object({
  username: z.string().trim().min(2, "Username must be at least 2 characters").max(120).optional(),
  phone: z.string().trim().max(24).optional(),
  bio: z.string().trim().max(400).optional(),
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required"),
  newPassword: z.string().min(6, "New password must be at least 6 characters").max(220),
});

const ExperienceSchema = z.object({
  title: z.string().trim().min(3, "Title must be at least 3 characters").max(200),
  description: z.string().trim().min(10, "Description must be at least 10 characters").max(4000),
  place: z.string().trim().min(2, "Place is required").max(160),
  price: z.number().finite().min(0, "Price cannot be negative").max(1000000),
});

const CreateOrderSchema = z.object({
  experienceId: z.string().trim().min(1, "Experience ID is required"),
  date: z.union([z.string(), z.date()]),
  timings: z.string().trim().min(1, "Time slot is required"),
  quantity: z.number().int().min(1, "At least 1 participant is required").max(20).default(1),
  offerCode: z.string().trim().optional(),
  guestName: z.string().trim().min(1).max(120).optional(),
  guestEmail: z.string().trim().email().optional(),
  guestPhone: z.string().trim().max(24).optional(),
});

const ValidatePaymentSchema = z.object({
  razorpay_payment_id: z.string().trim().min(1),
  razorpay_order_id: z.string().trim().min(1),
  razorpay_signature: z.string().trim().min(1),
});

export {
  UserSignupSchema,
  UserSigninSchema,
  UpdateProfileSchema,
  ChangePasswordSchema,
  ExperienceSchema,
  CreateOrderSchema,
  ValidatePaymentSchema,
};
