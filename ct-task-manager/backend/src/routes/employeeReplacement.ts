import { Router } from 'express';
import {
  getReplacementCandidates,
  previewEmployeeReplacement,
  executeEmployeeReplacement,
  getEmployeeReplacements,
  getEmployeeReplacementById,
  reverseEmployeeReplacement,
} from '../controllers/employeeReplacementController';
import { authenticate, authorizeRoles } from '../middleware/auth';

const router = Router();

router.use(authenticate);
router.use(authorizeRoles('super_admin', 'department_admin'));

router.get('/candidates', getReplacementCandidates);
router.get('/preview', previewEmployeeReplacement);
router.get('/', getEmployeeReplacements);
router.get('/:id', getEmployeeReplacementById);
router.post('/', executeEmployeeReplacement);
router.post('/:id/reverse', reverseEmployeeReplacement);

export default router;
