import { Router } from "express";
import {
  getAdmin,
  getAdminStats,
  getAllBookingsAdmin,
  getAllUsersAdmin,
  signin,
  signup,
  updateBookingStatusAdmin,
} from "../controllers/admin.controller.js";
import { adminMiddleware } from "../middlewares/auth.middleware.js";

const router = Router();

router.route("/get").get(adminMiddleware, getAdmin);
router.route("/signup").post(signup);
router.route("/signin").post(signin);
router.route("/stats").get(adminMiddleware, getAdminStats);
router.route("/bookings").get(adminMiddleware, getAllBookingsAdmin);
router.route("/bookings/:bookingId/status").patch(adminMiddleware, updateBookingStatusAdmin);
router.route("/users").get(adminMiddleware, getAllUsersAdmin);

export default router;
