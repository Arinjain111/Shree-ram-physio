import { Router, Request, Response } from 'express';
import prisma from '../lib/prisma';
import { asyncHandler, ApiError } from '../middleware/errorHandler';

const router = Router();

/**
 * DELETE /api/sessions/:id
 *
 * Deletes a single treatment session row from the cloud DB. Used by the
 * desktop client's `delete-treatment-session` IPC when the caller passes
 * `target='cloud'` or `target='both'`. Without this endpoint the local
 * delete would silently orphan the cloud row, which then re-appears on
 * the next full sync — confusing the user.
 *
 * Response shape mirrors `DELETE /api/invoices/:id` (`{ success: true,
 * message }`) so the desktop client's axios response unwrapping doesn't
 * branch on endpoint. Failure paths throw `ApiError` so the central
 * `errorHandler` formats the response (with `message`, `code`)
 * consistently with every other mutating endpoint. The Electron client
 * treats an HTTP 404 as idempotent success. (v2.6.0 audit E9: previously
 * returned `{ success: true, id }` which the client side had to special-
 * case away from the invoice shape.)
 */
router.delete('/:id', asyncHandler(async (req: Request, res: Response) => {
  const id = parseInt(req.params.id ?? '', 10);
  if (!Number.isFinite(id)) {
    throw new ApiError(400, 'Invalid session id', { code: 'INVALID_SESSION_ID' });
  }

  try {
    await prisma.treatmentSession.delete({ where: { id } });
  } catch (e: unknown) {
    if ((e as { code?: string })?.code === 'P2025') {
      throw new ApiError(404, 'Session not found', { code: 'SESSION_NOT_FOUND' });
    }
    throw e;
  }
  res.json({
    success: true,
    message: 'Session deleted successfully',
  });
}));

export default router;
