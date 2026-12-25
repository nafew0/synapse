import express from 'express';
import request from 'supertest';
import { Types } from 'mongoose';
import { PermissionBits, ResourceType } from 'librechat-data-provider';
import type { IUser } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';
import {
  createRequireApiKeyAuth,
  createCheckAgentTriggerAccess,
  createCheckRemoteAgentAccess,
} from './middleware';

const ISSUER = 'https://auth.bdren.test';
const KEY = 'sk-test-key';

function appFor(user: Partial<IUser>) {
  const userId = new Types.ObjectId();
  /** The factory types `req.user` as a full IUser, which Express's augmented Request does not match. */
  const auth = createRequireApiKeyAuth({
    validateAgentApiKey: async (key) =>
      key === KEY ? { userId, keyId: new Types.ObjectId() } : null,
    findUser: async () => ({ _id: userId, ...user }) as IUser,
    isPrincipalActive: async () => true,
  });
  const app = express();
  app.get('/api/agents/v1/models', auth as unknown as RequestHandler, (_req, res) => {
    res.json({ ok: true });
  });
  return app;
}

const ssoUser = { provider: 'openid', openidId: 'sub-1', openidIssuer: ISSUER };
const localUser = { provider: 'local' };
const listModels = (user: Partial<IUser>) =>
  request(appFor(user)).get('/api/agents/v1/models').set('Authorization', `Bearer ${KEY}`);

describe('API key auth with SSO-only sign-in', () => {
  afterEach(() => {
    delete process.env.BDREN_SSO_ONLY;
    delete process.env.BDREN_ISSUER;
  });

  it('refuses a key whose account does not sign in through bdren.ai while on', async () => {
    process.env.BDREN_SSO_ONLY = 'true';
    process.env.BDREN_ISSUER = ISSUER;

    const res = await listModels(localUser);

    expect(res.status).toBe(401);
    expect(res.body.error).toMatchObject({ code: 'SSO_REQUIRED', type: 'invalid_request_error' });
  });

  it("accepts an SSO user's key while on", async () => {
    process.env.BDREN_SSO_ONLY = 'true';
    process.env.BDREN_ISSUER = ISSUER;

    expect((await listModels(ssoUser)).status).toBe(200);
  });

  it('accepts any valid key while off', async () => {
    process.env.BDREN_SSO_ONLY = 'false';

    expect((await listModels(localUser)).status).toBe(200);
  });
});

describe('createCheckRemoteAgentAccess', () => {
  it('hands the settled external id of the owner to every permission lookup', async () => {
    const getEffectivePermissions = jest.fn(async () => PermissionBits.VIEW);
    const checkAccess = createCheckRemoteAgentAccess({
      getAgent: jest.fn(async () => ({ _id: new Types.ObjectId() })),
      getEffectivePermissions,
    });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      Object.assign(req, { user: { id: 'owner', role: 'USER', idOnTheSource: null } });
      next();
    });
    app.post('/chat', checkAccess, (_req, res) => {
      res.status(204).send();
    });

    await request(app).post('/chat').send({ model: 'agent-1' }).expect(204);

    for (const resourceType of [ResourceType.AGENT, ResourceType.REMOTE_AGENT]) {
      expect(getEffectivePermissions).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'owner',
          role: 'USER',
          idOnTheSource: null,
          resourceType,
        }),
      );
    }
  });

  it('preserves model-based authorization for existing remote agent routes', async () => {
    const getAgent = jest.fn(async () => ({ _id: new Types.ObjectId() }));
    const checkAccess = createCheckRemoteAgentAccess({
      getAgent,
      getEffectivePermissions: jest.fn(async () => PermissionBits.VIEW),
    });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      Object.assign(req, { user: { id: new Types.ObjectId().toString(), role: 'USER' } });
      next();
    });
    app.post('/chat', checkAccess, (_req, res) => {
      res.status(204).send();
    });

    const response = await request(app).post('/chat').send({ model: 'agent-1' });

    expect(response.status).toBe(204);
    expect(getAgent).toHaveBeenCalledWith({ id: 'agent-1' });
  });
});

describe('createCheckAgentTriggerAccess', () => {
  it('authorizes the actual event target instead of a top-level model field', async () => {
    const getAgent = jest.fn(async () => ({ _id: new Types.ObjectId() }));
    const getEffectivePermissions = jest.fn(async () => PermissionBits.VIEW);
    const checkAccess = createCheckAgentTriggerAccess({ getAgent, getEffectivePermissions });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      Object.assign(req, { user: { id: new Types.ObjectId().toString(), role: 'USER' } });
      next();
    });
    app.post('/events', checkAccess, (_req, res) => {
      res.status(204).send();
    });

    const response = await request(app)
      .post('/events')
      .send({
        model: 'decoy-agent',
        target: { agentId: 'target-agent' },
      });

    expect(response.status).toBe(204);
    expect(getAgent).toHaveBeenCalledWith({ id: 'target-agent' });
    expect(getAgent).not.toHaveBeenCalledWith({ id: 'decoy-agent' });
  });

  it('does not fall back to model when the event target is absent', async () => {
    const getAgent = jest.fn(async () => ({ _id: new Types.ObjectId() }));
    const checkAccess = createCheckAgentTriggerAccess({
      getAgent,
      getEffectivePermissions: jest.fn(async () => PermissionBits.VIEW),
    });
    const app = express();
    app.use(express.json());
    app.post('/events', checkAccess, (_req, res) => {
      res.status(204).send();
    });

    const response = await request(app).post('/events').send({ model: 'decoy-agent' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('missing_model');
    expect(getAgent).not.toHaveBeenCalled();
  });
});
