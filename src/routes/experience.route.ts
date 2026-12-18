import { Router } from "express";
import { adminMiddleware, isLoggedIn, optionalLoggedIn } from "../middlewares/auth.middleware.js";
import {
  addOrUpdateReview,
  creatBookings,
  createExperience,
  deleteExperience,
  getAllExperiences,
  getDetailsOfExperience,
  getExperienceAvailability,
  getExperienceByPages,
  getExperienceEnrichment,
  getExperienceReviews,
  getMapLocations,
  getPersonalizedRecommendations,
  getRelatedExperiences,
  handlePayment,
  recordPaymentFailure,
  searchExperiences,
  updateExperience,
  validatePayment,
  validatePromo,
} from "../controllers/experience.controller.js";
import { upload } from "../middlewares/multer.middleware.js";

const router = Router();

router.route("/").get(getAllExperiences);
router.route("/limit/experiences").get(getExperienceByPages);
router.route("/search/all").get(searchExperiences);
router.route("/map/locations").get(getMapLocations);
router.route("/recommendations/personalized").get(optionalLoggedIn, getPersonalizedRecommendations);

router.route("/create").post(adminMiddleware, upload.single("pic"), createExperience);
router.route("/delete/:_id").delete(adminMiddleware, deleteExperience);
router.route("/update/:_id").patch(adminMiddleware, upload.single("pic"), updateExperience);

router.route("/bookings").post(isLoggedIn, creatBookings);
router.route("/promo/validate").post(isLoggedIn, validatePromo);
router.route("/payment/order").post(isLoggedIn, handlePayment);
router.route("/order/validate").post(isLoggedIn, validatePayment);
router.route("/payment/failure").post(isLoggedIn, recordPaymentFailure);

router.route("/:id/enrichment").get(getExperienceEnrichment);
router.route("/:id/availability").get(getExperienceAvailability);
router.route("/:id/reviews").get(getExperienceReviews).post(isLoggedIn, addOrUpdateReview);
router.route("/:id/related").get(getRelatedExperiences);
router.route("/:id").get(getDetailsOfExperience);

export default router;
