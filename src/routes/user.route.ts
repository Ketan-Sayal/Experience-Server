import { Router } from "express";
import {
  cancelUserBooking,
  changeUserPassword,
  getBookingDetails,
  getSavedExperiences,
  getUserDashboard,
  getUserData,
  getUserNotifications,
  getUserPurchases,
  markAllNotificationsRead,
  markNotificationRead,
  recordRecentlyViewed,
  rescheduleUserBooking,
  signin,
  signout,
  signup,
  toggleSavedExperience,
  updateUserProfile,
} from "../controllers/user.controller.js";
import { isLoggedIn } from "../middlewares/auth.middleware.js";

const router = Router();

router.route("/signup").post(signup);
router.route("/signin").post(signin);
router.route("/signout").post(signout);
router.route("/user/data").get(isLoggedIn, getUserData);
router.route("/user/profile").patch(isLoggedIn, updateUserProfile);
router.route("/user/password").patch(isLoggedIn, changeUserPassword);
router.route("/user/purchases").get(isLoggedIn, getUserPurchases);
router.route("/dashboard").get(isLoggedIn, getUserDashboard);
router.route("/saved").get(isLoggedIn, getSavedExperiences);
router.route("/saved/:experienceId").post(isLoggedIn, toggleSavedExperience);
router.route("/recently-viewed/:experienceId").post(isLoggedIn, recordRecentlyViewed);
router.route("/bookings/:bookingId").get(isLoggedIn, getBookingDetails);
router.route("/bookings/:bookingId/cancel").patch(isLoggedIn, cancelUserBooking);
router.route("/bookings/:bookingId/reschedule").patch(isLoggedIn, rescheduleUserBooking);
router.route("/notifications").get(isLoggedIn, getUserNotifications);
router.route("/notifications/read-all").patch(isLoggedIn, markAllNotificationsRead);
router.route("/notifications/:id/read").patch(isLoggedIn, markNotificationRead);

export default router;
