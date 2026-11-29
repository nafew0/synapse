import type { Request, Response } from 'express';

export interface ManifestSection {
  key: string;
  title: string;
  paths: Record<string, string>;
}

/** Console sections Synapse offers to institution admins; `{orgId}` is the bdren.ai organization id. */
export const ADMIN_SECTIONS: readonly ManifestSection[] = [
  {
    key: 'knowledge',
    title: 'Knowledge base',
    paths: {
      list: 'GET /api/bdren/institutions/{orgId}/knowledge',
      storage: 'GET /api/bdren/institutions/{orgId}/knowledge/storage?days',
      uploadUrl: 'POST /api/bdren/institutions/{orgId}/knowledge/upload-url',
      update: 'PATCH /api/bdren/institutions/{orgId}/knowledge/{id}',
      remove: 'DELETE /api/bdren/institutions/{orgId}/knowledge/{id}',
      retry: 'POST /api/bdren/institutions/{orgId}/knowledge/{id}/retry',
    },
  },
  {
    key: 'access-groups',
    title: 'Access groups',
    paths: {
      list: 'GET /api/bdren/institutions/{orgId}/groups',
      create: 'POST /api/bdren/institutions/{orgId}/groups',
      update: 'PATCH /api/bdren/institutions/{orgId}/groups/{id}',
      remove: 'DELETE /api/bdren/institutions/{orgId}/groups/{id}',
      agents: 'GET /api/bdren/institutions/{orgId}/agents',
      members: 'GET /api/bdren/institutions/{orgId}/members',
    },
  },
  {
    key: 'usage',
    title: 'Usage',
    paths: {
      daily: 'GET /api/bdren/institutions/{orgId}/usage/daily?start&end',
      models: 'GET /api/bdren/institutions/{orgId}/usage/models?start&end',
      members: 'GET /api/bdren/institutions/{orgId}/usage/members?start&end',
    },
  },
];

/** Institution formats: offered only when the server can draft them. */
export const FORMATS_SECTION: ManifestSection = {
  key: 'formats',
  title: 'Templates',
  paths: {
    list: 'GET /api/bdren/institutions/{orgId}/formats',
    get: 'GET /api/bdren/institutions/{orgId}/formats/{id}',
    asset: 'GET /api/bdren/institutions/{orgId}/formats/{id}/assets/{name}',
    uploadUrl: 'POST /api/bdren/institutions/{orgId}/knowledge/upload-url (useAsFormat)',
    create: 'POST /api/bdren/institutions/{orgId}/knowledge/{documentId}/format',
    update: 'PATCH /api/bdren/institutions/{orgId}/formats/{id}',
    approve: 'POST /api/bdren/institutions/{orgId}/formats/{id}/approve',
    redraft: 'POST /api/bdren/institutions/{orgId}/formats/{id}/redraft',
    remove: 'DELETE /api/bdren/institutions/{orgId}/formats/{id}',
  },
};

export function manifestHandler(withFormats: boolean) {
  const sections = withFormats ? [...ADMIN_SECTIONS, FORMATS_SECTION] : ADMIN_SECTIONS;
  return (_req: Request, res: Response): void => {
    res.json({ app: 'synapse', version: 1, sections });
  };
}
