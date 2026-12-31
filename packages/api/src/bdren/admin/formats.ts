import type { Response } from 'express';
import type { AdminFormatDeps } from '~/admin/formats';
import type { AdminRequest } from './types';
import type { Auditor } from './audit';
import { createAdminFormatHandlers } from '~/admin/formats';
import { withAudit } from './audit';

export type ConsoleFormatDeps = Omit<AdminFormatDeps, 'resolveTenant'> & { audit: Auditor };

type FormatHandler = (req: AdminRequest, res: Response) => Promise<void>;

export interface ConsoleFormatHandlers {
  list: FormatHandler;
  get: FormatHandler;
  asset: FormatHandler;
  create: FormatHandler;
  update: FormatHandler;
  approve: FormatHandler;
  redraft: FormatHandler;
  remove: FormatHandler;
  addField: FormatHandler;
  updateField: FormatHandler;
  removeField: FormatHandler;
}

/** The console-facing format handlers. The tenant is only ever `req.bdren.tenantId`. */
export function createConsoleFormatHandlers(deps: ConsoleFormatDeps): ConsoleFormatHandlers {
  const formats = createAdminFormatHandlers({
    methods: deps.methods,
    store: deps.store,
    drafter: deps.drafter,
    resolveTenant: (req, res) => {
      const tenantId = (req as AdminRequest).bdren?.tenantId;
      if (!tenantId) {
        res.status(403).json({ error: 'No institution context' });
        return null;
      }
      return tenantId;
    },
  });
  const formatTarget = (req: AdminRequest) => ({
    target: { type: 'kb_format', id: String(req.params.formatId) },
  });
  const audited = (action: string, handler: FormatHandler) =>
    withAudit(deps.audit, action, formatTarget, handler);

  return {
    list: formats.list,
    get: formats.get,
    asset: formats.asset,
    create: withAudit(
      deps.audit,
      'institution.kb_format_created',
      (req) => ({ target: { type: 'kb_document', id: String(req.params.documentId) } }),
      formats.create,
    ),
    update: audited('institution.kb_format_updated', formats.update),
    approve: audited('institution.kb_format_approved', formats.approve),
    redraft: audited('institution.kb_format_redrafted', formats.redraft),
    remove: audited('institution.kb_format_deleted', formats.remove),
    addField: audited('institution.kb_format_field_added', formats.addField),
    updateField: audited('institution.kb_format_field_updated', formats.updateField),
    removeField: audited('institution.kb_format_field_removed', formats.removeField),
  };
}
