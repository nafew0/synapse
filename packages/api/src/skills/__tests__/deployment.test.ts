import fs from 'fs';
import os from 'os';
import path from 'path';
import { Types } from 'mongoose';
import { logger, getTenantId, tenantStorage } from '@librechat/data-schemas';
import type { CodeEnvRef } from 'librechat-data-provider';
import type { DeploymentSkillBaseMethods } from '../deployment';
import type { ServerRequest } from '~/types';
import {
  DEPLOYMENT_SKILLS_DIR_ENV,
  createDeploymentSkillMethods,
  getDeploymentSkillById,
  getDeploymentSkillDownloadStream,
  getDeploymentSkillIds,
  initializeDeploymentSkills,
  loadDeploymentSkillsFromDirectory,
  mergeDeploymentSkillIds,
  resolveDeploymentSkillDirectory,
} from '../deployment';
import { primeSkillFiles } from '../../agents/skillFiles';
import { createCodeApiUploadRegistry } from '~/utils';

const DESCRIPTION = 'Use this skill when the deployment needs a shared testing fixture.';

const uploadRegistry = createCodeApiUploadRegistry();

/** A signed-in request as priming needs it: a principal and the app's upload registry. */
const primeRequest = (tenantId?: string): ServerRequest =>
  ({
    user: { id: 'user-1', tenantId },
    app: { locals: { codeApiUploadRegistry: uploadRegistry } },
  }) as unknown as ServerRequest;

const DAY_MS = 24 * 60 * 60 * 1000;
/** One clock for file timestamps and DB fixtures, so ordering never follows today's date. */
const CLOCK_ORIGIN = Date.parse('2026-12-01T00:00:00.000Z');

function atDay(offset: number): Date {
  return new Date(CLOCK_ORIGIN + offset * DAY_MS);
}

let tempRoots: string[] = [];

async function makeTempRoot(): Promise<string> {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'deployment-skills-'));
  tempRoots.push(root);
  return root;
}

async function writeDeploymentSkill(
  root: string,
  options: {
    skillsDir?: string;
    folder?: string;
    name?: string;
    alwaysApply?: boolean;
    frontmatter?: string;
    /** Pins the SKILL.md modification time, which becomes the skill's `updatedAt`. */
    modifiedAt?: Date;
  } = {},
): Promise<string> {
  const skillsDir = options.skillsDir ?? 'skill';
  const folder = options.folder ?? options.name ?? 'analysis-kit';
  const name = options.name ?? folder;
  const skillDir = path.join(root, skillsDir, folder);
  const skillMdPath = path.join(skillDir, 'SKILL.md');
  await fs.promises.mkdir(path.join(skillDir, 'references'), { recursive: true });
  await fs.promises.mkdir(path.join(skillDir, 'assets'), { recursive: true });
  await fs.promises.writeFile(
    skillMdPath,
    options.frontmatter ??
      [
        '---',
        `name: ${name}`,
        `description: ${DESCRIPTION}`,
        'allowed-tools:',
        '  - execute_code',
        'disable-model-invocation: true',
        'user-invocable: false',
        `always-apply: ${options.alwaysApply === true ? 'true' : 'false'}`,
        '---',
        '',
        '# Analysis Kit',
        '',
        'Read references/guide.txt before answering.',
      ].join('\n'),
  );
  await fs.promises.writeFile(path.join(skillDir, 'references', 'guide.txt'), 'reference notes');
  await fs.promises.writeFile(path.join(skillDir, 'assets', 'pixel.bin'), Buffer.from([0, 1, 2]));
  if (options.modifiedAt) {
    await fs.promises.utimes(skillMdPath, options.modifiedAt, options.modifiedAt);
  }
  return skillDir;
}

function encodeTestCursor(row: { _id: Types.ObjectId; updatedAt: Date }): string {
  return Buffer.from(
    JSON.stringify({
      updatedAt: row.updatedAt.toISOString(),
      _id: row._id.toString(),
    }),
  ).toString('base64');
}

afterEach(async () => {
  const emptyRoot = await makeTempRoot();
  await initializeDeploymentSkills({ projectRoot: emptyRoot, env: {} });
  await Promise.all(
    tempRoots.map((root) => fs.promises.rm(root, { recursive: true, force: true })),
  );
  tempRoots = [];
});

describe('resolveDeploymentSkillDirectory', () => {
  it('defaults to project root ./skill', () => {
    const root = path.join(os.tmpdir(), 'librechat-root');
    expect(resolveDeploymentSkillDirectory({ projectRoot: root, env: {} })).toEqual({
      directory: path.join(root, 'skill'),
      explicitlyConfigured: false,
    });
  });

  it('honors a relative DEPLOYMENT_SKILLS_DIR override', () => {
    const root = path.join(os.tmpdir(), 'librechat-root');
    const env = { [DEPLOYMENT_SKILLS_DIR_ENV]: 'config/skills' };
    expect(resolveDeploymentSkillDirectory({ projectRoot: root, env })).toEqual({
      directory: path.join(root, 'config', 'skills'),
      explicitlyConfigured: true,
    });
  });
});

describe('getDeploymentSkillDownloadStream', () => {
  async function loadGuide(): Promise<string> {
    const root = await makeTempRoot();
    const skillDir = await writeDeploymentSkill(root);
    await initializeDeploymentSkills({ projectRoot: root, env: {} });
    return path.join(skillDir, 'references', 'guide.txt');
  }

  it('streams a registered file that still exists', async () => {
    const guide = await loadGuide();

    const stream = await getDeploymentSkillDownloadStream(guide);

    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk));
    }
    expect(Buffer.concat(chunks).toString('utf8')).toBe('reference notes');
  });

  it('rejects when a registered file was deleted after the registry loaded', async () => {
    const guide = await loadGuide();
    await fs.promises.rm(guide);

    await expect(getDeploymentSkillDownloadStream(guide)).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('rejects a path the registry does not know', async () => {
    const guide = await loadGuide();

    await expect(getDeploymentSkillDownloadStream(`${guide}.unregistered`)).rejects.toThrow(
      'Deployment skill file is not registered',
    );
  });

  it('keeps serving a file deleted after its stream was opened', async () => {
    const guide = await loadGuide();

    const stream = await getDeploymentSkillDownloadStream(guide);
    await fs.promises.rm(guide);

    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk));
    }
    expect(Buffer.concat(chunks).toString('utf8')).toBe('reference notes');
  });

  it('closes the file when the stream is destroyed before it is read', async () => {
    const guide = await loadGuide();

    const stream = (await getDeploymentSkillDownloadStream(guide)) as fs.ReadStream;
    const closed = new Promise<void>((resolve) => stream.once('close', () => resolve()));
    stream.destroy();

    await expect(closed).resolves.toBeUndefined();
  });
});

describe('loadDeploymentSkillsFromDirectory', () => {
  it('treats a missing default directory as an empty deployment catalog', async () => {
    const root = await makeTempRoot();
    const registry = await loadDeploymentSkillsFromDirectory(path.join(root, 'skill'), {
      projectRoot: root,
    });
    expect(registry.list()).toEqual([]);
  });

  it('fails startup validation when an explicitly configured directory is missing', async () => {
    const root = await makeTempRoot();
    await expect(
      loadDeploymentSkillsFromDirectory(path.join(root, 'missing-skills'), {
        projectRoot: root,
        explicitlyConfigured: true,
      }),
    ).rejects.toThrow(/Deployment skills directory not found/);
  });

  it('loads bundled skills and their files without touching the DB', async () => {
    const root = await makeTempRoot();
    await writeDeploymentSkill(root, { name: 'analysis-kit', alwaysApply: true });

    const registry = await loadDeploymentSkillsFromDirectory(path.join(root, 'skill'), {
      projectRoot: root,
    });
    const [skill] = registry.list();

    expect(skill).toMatchObject({
      name: 'analysis-kit',
      description: DESCRIPTION,
      source: 'deployment',
      deployment: true,
      isPublic: true,
      alwaysApply: true,
      allowedTools: ['execute_code'],
      disableModelInvocation: true,
      userInvocable: false,
      authorName: 'Deployment',
      sourceMetadata: { deployment: true, directory: 'skill/analysis-kit' },
    });
    expect(skill.fileCount).toBe(2);
    expect(skill.files.map((file) => [file.relativePath, file.category])).toEqual([
      ['assets/pixel.bin', 'asset'],
      ['references/guide.txt', 'reference'],
    ]);
    expect(skill.files.find((file) => file.relativePath === 'references/guide.txt')).toMatchObject({
      source: 'deployment',
      content: 'reference notes',
      isBinary: false,
      mimeType: 'text/plain',
    });
    expect(skill.files.find((file) => file.relativePath === 'assets/pixel.bin')).toMatchObject({
      isBinary: true,
    });
  });

  it('leaves local build artefacts out of the files it uploads', async () => {
    const root = await makeTempRoot();
    await writeDeploymentSkill(root, { name: 'analysis-kit' });
    const scripts = path.join(root, 'skill', 'analysis-kit', 'scripts');
    await fs.promises.mkdir(path.join(scripts, '__pycache__'), { recursive: true });
    await fs.promises.writeFile(path.join(scripts, 'convert.py'), 'print("hello")\n');
    await fs.promises.writeFile(
      path.join(scripts, '__pycache__', 'convert.cpython-314.pyc'),
      Buffer.from([0xcb, 0x0d, 0x0d, 0x0a]),
    );
    await fs.promises.writeFile(path.join(scripts, 'stale.pyc'), Buffer.from([0xcb, 0x0d]));

    const registry = await loadDeploymentSkillsFromDirectory(path.join(root, 'skill'), {
      projectRoot: root,
    });
    const [skill] = registry.list();

    expect(skill.files.map((file) => file.relativePath)).toEqual([
      'assets/pixel.bin',
      'references/guide.txt',
      'scripts/convert.py',
    ]);
  });

  it('loads a skill with an unrecognized frontmatter key and warns about it', async () => {
    const root = await makeTempRoot();
    await writeDeploymentSkill(root, {
      name: 'unknown-key-frontmatter',
      frontmatter: [
        '---',
        'name: unknown-key-frontmatter',
        `description: ${DESCRIPTION}`,
        'unknown-key: nope',
        'references:',
        '  - references/guide.txt',
        '---',
        '',
        'Body',
      ].join('\n'),
    });
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);

    const registry = await loadDeploymentSkillsFromDirectory(path.join(root, 'skill'), {
      projectRoot: root,
    });

    expect(registry.list().map((skill) => skill.name)).toEqual(['unknown-key-frontmatter']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('frontmatter.unknown-key'));
    warn.mockRestore();
  });

  it('canonicalizes recognized frontmatter key variants before deriving runtime fields', async () => {
    const root = await makeTempRoot();
    await writeDeploymentSkill(root, {
      name: 'case-variant-frontmatter',
      frontmatter: [
        '---',
        'name: case-variant-frontmatter',
        `description: ${DESCRIPTION}`,
        'Allowed-Tools:',
        '  - execute_code',
        'User-Invocable: false',
        '---',
        '',
        'Body',
      ].join('\n'),
    });

    const registry = await loadDeploymentSkillsFromDirectory(path.join(root, 'skill'), {
      projectRoot: root,
    });

    expect(registry.list()[0]).toMatchObject({
      allowedTools: ['execute_code'],
      userInvocable: false,
      frontmatter: {
        'allowed-tools': ['execute_code'],
        'user-invocable': false,
      },
    });
  });

  it('rejects case-colliding recognized frontmatter keys at startup', async () => {
    const root = await makeTempRoot();
    await writeDeploymentSkill(root, {
      name: 'case-collision-frontmatter',
      frontmatter: [
        '---',
        'name: case-collision-frontmatter',
        `description: ${DESCRIPTION}`,
        'allowed-tools:',
        '  - read_file',
        'Allowed-Tools:',
        '  - execute_code',
        '---',
        '',
        'Body',
      ].join('\n'),
    });

    await expect(
      loadDeploymentSkillsFromDirectory(path.join(root, 'skill'), { projectRoot: root }),
    ).rejects.toThrow(/both resolve to "allowed-tools"/);
  });

  it('rejects malformed SKILL.md frontmatter at startup', async () => {
    const root = await makeTempRoot();
    await writeDeploymentSkill(root, {
      name: 'bad-frontmatter',
      frontmatter: [
        '---',
        'name: bad-frontmatter',
        `description: ${DESCRIPTION}`,
        'user-invocable: maybe',
        '---',
        '',
        'Body',
      ].join('\n'),
    });

    await expect(
      loadDeploymentSkillsFromDirectory(path.join(root, 'skill'), { projectRoot: root }),
    ).rejects.toThrow(/frontmatter\.user-invocable/);
  });

  it('validates bundled file paths at startup', async () => {
    const root = await makeTempRoot();
    const skillDir = await writeDeploymentSkill(root, { name: 'bad-path' });
    await fs.promises.writeFile(path.join(skillDir, 'references', 'bad path.txt'), 'bad');

    await expect(
      loadDeploymentSkillsFromDirectory(path.join(root, 'skill'), { projectRoot: root }),
    ).rejects.toThrow(/relativePath: Relative path contains invalid characters/);
  });

  it('rejects duplicate deployment skill names', async () => {
    const root = await makeTempRoot();
    await writeDeploymentSkill(root, { folder: 'one', name: 'duplicate-name' });
    await writeDeploymentSkill(root, { folder: 'two', name: 'duplicate-name' });

    await expect(
      loadDeploymentSkillsFromDirectory(path.join(root, 'skill'), { projectRoot: root }),
    ).rejects.toThrow(/Duplicate deployment skill name "duplicate-name"/);
  });
});

describe('createDeploymentSkillMethods', () => {
  it('puts deployment skills into the model list, and counts them against its limit', async () => {
    const root = await makeTempRoot();
    await writeDeploymentSkill(root, {
      skillsDir: 'config/skills',
      name: 'kit-one',
      frontmatter: `---\nname: kit-one\ndescription: ${DESCRIPTION}\n---\n\nKit body`,
    });
    await initializeDeploymentSkills({
      projectRoot: root,
      env: { [DEPLOYMENT_SKILLS_DIR_ENV]: 'config/skills' },
    });
    const stored = {
      _id: new Types.ObjectId(),
      name: 'db-skill',
      description: 'A persisted skill.',
      author: new Types.ObjectId(),
      version: 1,
      fileCount: 0,
    };
    const methods = createDeploymentSkillMethods({
      listSkillsByAccess: async (
        _params: Parameters<NonNullable<DeploymentSkillBaseMethods['listSkillsByAccess']>>[0],
      ) => ({
        skills: [stored],
        has_more: false,
        after: null,
      }),
    });
    const accessibleIds = mergeDeploymentSkillIds([stored._id]);
    const listed = { on: [], off: [], allOn: true };

    const whole = await methods.listSkillsByAccess?.({ accessibleIds, limit: 2, listed });
    const cut = await methods.listSkillsByAccess?.({ accessibleIds, limit: 1, listed });

    expect(whole?.skills.map((skill) => skill.name)).toEqual(['kit-one', 'db-skill']);
    expect(whole?.has_more).toBe(false);
    expect(cut?.skills.map((skill) => skill.name)).toEqual(['kit-one']);
    expect(cut?.has_more).toBe(true);
  });

  it('merges deployment skills into read paths while stripping them from DB calls', async () => {
    const root = await makeTempRoot();
    await writeDeploymentSkill(root, {
      skillsDir: 'config/skills',
      name: 'analysis-kit',
      alwaysApply: true,
    });
    await initializeDeploymentSkills({
      projectRoot: root,
      env: { [DEPLOYMENT_SKILLS_DIR_ENV]: 'config/skills' },
    });

    const deploymentId = getDeploymentSkillIds()[0];
    const dbId = new Types.ObjectId();
    const dbAuthor = new Types.ObjectId();
    const dbSkill = {
      _id: dbId,
      name: 'db-skill',
      description: 'A persisted skill.',
      body: 'persisted body',
      author: dbAuthor,
      version: 3,
      fileCount: 0,
      updatedAt: new Date(0),
    };
    const base: DeploymentSkillBaseMethods = {
      getSkillById: jest.fn(async (id) => (id.toString() === dbId.toString() ? dbSkill : null)),
      getSkillByName: jest.fn(async (name) => (name === dbSkill.name ? dbSkill : null)),
      listSkillsByAccess: jest.fn(async () => ({
        skills: [dbSkill],
        has_more: false,
        after: null,
      })),
      listAlwaysApplySkills: jest.fn(async () => ({
        skills: [{ _id: dbId, name: 'db-always', body: 'db always', author: dbAuthor }],
        has_more: false,
        after: null,
      })),
      listSkillFiles: jest.fn(async () => []),
      getSkillFileByPath: jest.fn(async () => null),
      updateSkillFileContent: jest.fn(async () => undefined),
      updateSkillFileCodeEnvIds: jest.fn(async (updates) => ({
        matchedCount: updates.length,
        modifiedCount: updates.length,
      })),
    };

    const methods = createDeploymentSkillMethods(base);
    const mergedIds = mergeDeploymentSkillIds([dbId]);

    expect(mergedIds.map((id) => id.toString())).toEqual([
      dbId.toString(),
      deploymentId.toString(),
    ]);

    const deploymentSkill = await methods.getSkillById(deploymentId);
    expect(deploymentSkill).toMatchObject({ name: 'analysis-kit', source: 'deployment' });
    expect(base.getSkillById).not.toHaveBeenCalled();

    const listed = await methods.listSkillsByAccess?.({
      accessibleIds: mergedIds,
      limit: 10,
    });
    expect(listed?.skills.map((skill) => skill.name).sort()).toEqual(['analysis-kit', 'db-skill']);
    expect(base.listSkillsByAccess).toHaveBeenCalledWith({
      accessibleIds: [dbId],
      limit: 10,
    });

    const alwaysApply = await methods.listAlwaysApplySkills?.({
      accessibleIds: mergedIds,
      limit: 10,
    });
    expect(alwaysApply?.skills.map((skill) => skill.name).sort()).toEqual([
      'analysis-kit',
      'db-always',
    ]);
    expect(base.listAlwaysApplySkills).toHaveBeenCalledWith({
      accessibleIds: [dbId],
      limit: 10,
    });

    const files = await methods.listSkillFiles?.(deploymentId);
    expect(files?.map((file) => file.relativePath).sort()).toEqual([
      'assets/pixel.bin',
      'references/guide.txt',
    ]);
    const guideFile = files?.find((file) => file.relativePath === 'references/guide.txt');
    expect(guideFile?._id).toBeInstanceOf(Types.ObjectId);
    expect(guideFile?.skillId.toString()).toBe(deploymentId.toString());
    expect(guideFile).toMatchObject({
      file_id: expect.any(String),
      filename: 'guide.txt',
      source: 'deployment',
      mimeType: 'text/plain',
      bytes: 'reference notes'.length,
      category: 'reference',
      isExecutable: false,
      author: expect.any(Types.ObjectId),
    });
    expect(guideFile?.createdAt.getTime()).toEqual(expect.any(Number));
    expect(guideFile?.updatedAt.getTime()).toEqual(expect.any(Number));
    expect(guideFile).not.toHaveProperty('content');
    expect(base.listSkillFiles).not.toHaveBeenCalled();

    await methods.updateSkillFileContent?.(deploymentId, 'references/guide.txt', {
      content: 'updated content',
      isBinary: false,
    });
    const updatedFile = await methods.getSkillFileByPath?.(deploymentId, 'references/guide.txt');
    expect(updatedFile?.content).toBe('updated content');
    expect(base.updateSkillFileContent).not.toHaveBeenCalled();
    await methods.updateSkillFileContent?.(
      dbId,
      'references/db.txt',
      { content: 'db text' },
      'db-revision',
    );
    expect(base.updateSkillFileContent).toHaveBeenCalledWith(
      dbId,
      'references/db.txt',
      { content: 'db text' },
      'db-revision',
    );

    const codeEnvRef: CodeEnvRef = {
      kind: 'skill',
      id: deploymentId.toString(),
      version: 1,
      storage_session_id: 'storage-session',
      file_id: 'file-id',
    };
    const updateResult = await methods.updateSkillFileCodeEnvIds?.([
      { skillId: deploymentId, relativePath: 'references/guide.txt', codeEnvRef },
      { skillId: dbId, relativePath: 'references/db.txt', codeEnvRef },
    ]);

    expect(updateResult).toEqual({ matchedCount: 1, modifiedCount: 1 });
    expect(base.updateSkillFileCodeEnvIds).toHaveBeenCalledWith([
      { skillId: dbId, relativePath: 'references/db.txt', codeEnvRef },
    ]);
    expect(
      (await methods.getSkillFileByPath?.(deploymentId, 'references/guide.txt'))?.codeEnvRef,
    ).toEqual(codeEnvRef);
    const guideWithRef = (await methods.listSkillFiles?.(deploymentId))?.find(
      (file) => file.relativePath === 'references/guide.txt',
    );
    expect(guideWithRef?.codeEnvRef).toEqual(codeEnvRef);
    expect(guideWithRef).not.toHaveProperty('content');
  });

  it('lets deployment skills shadow persisted skills with the same name', async () => {
    const root = await makeTempRoot();
    await writeDeploymentSkill(root, {
      skillsDir: 'config/skills',
      name: 'analysis-kit',
      alwaysApply: true,
    });
    await initializeDeploymentSkills({
      projectRoot: root,
      env: { [DEPLOYMENT_SKILLS_DIR_ENV]: 'config/skills' },
    });

    const deploymentId = getDeploymentSkillIds()[0];
    const dbId = new Types.ObjectId();
    const otherId = new Types.ObjectId();
    const dbAuthor = new Types.ObjectId();
    const shadowedSkill = {
      _id: dbId,
      name: 'analysis-kit',
      description: 'A persisted duplicate skill.',
      body: 'persisted duplicate body',
      author: dbAuthor,
      version: 9,
      fileCount: 0,
      updatedAt: new Date(Date.now() + 60_000),
    };
    const otherSkill = {
      _id: otherId,
      name: 'db-skill',
      description: 'A persisted non-duplicate skill.',
      body: 'persisted body',
      author: dbAuthor,
      version: 1,
      fileCount: 0,
      updatedAt: new Date(0),
    };
    const base: DeploymentSkillBaseMethods = {
      getSkillByName: jest.fn(async (name) => (name === shadowedSkill.name ? shadowedSkill : null)),
      listSkillsByAccess: jest.fn(async () => ({
        skills: [shadowedSkill, otherSkill],
        has_more: false,
        after: null,
      })),
      listAlwaysApplySkills: jest.fn(async () => ({
        skills: [
          {
            _id: dbId,
            name: shadowedSkill.name,
            body: shadowedSkill.body,
            author: dbAuthor,
            updatedAt: shadowedSkill.updatedAt,
          },
          {
            _id: otherId,
            name: 'db-always',
            body: 'db always',
            author: dbAuthor,
            updatedAt: otherSkill.updatedAt,
          },
        ],
        has_more: false,
        after: null,
      })),
    };

    const methods = createDeploymentSkillMethods(base);
    const mergedIds = mergeDeploymentSkillIds([dbId, otherId]);
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => logger);

    const byName = await methods.getSkillByName?.(shadowedSkill.name, mergedIds, {
      preferUserInvocable: true,
    });
    expect(byName).toMatchObject({
      _id: deploymentId,
      name: shadowedSkill.name,
      source: 'deployment',
    });
    expect(base.getSkillByName).not.toHaveBeenCalled();

    const listed = await methods.listSkillsByAccess?.({
      accessibleIds: mergedIds,
      limit: 10,
    });
    expect(listed?.skills.map((skill) => [skill.name, skill._id.toString()]).sort()).toEqual([
      ['analysis-kit', deploymentId.toString()],
      ['db-skill', otherId.toString()],
    ]);

    await methods.listSkillsByAccess?.({
      accessibleIds: mergedIds,
      limit: 10,
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('persisted list skill row(s) shadowed'),
    );

    const alwaysApply = await methods.listAlwaysApplySkills?.({
      accessibleIds: mergedIds,
      limit: 10,
    });
    expect(alwaysApply?.skills.map((skill) => [skill.name, skill._id.toString()]).sort()).toEqual([
      ['analysis-kit', deploymentId.toString()],
      ['db-always', otherId.toString()],
    ]);

    await methods.listAlwaysApplySkills?.({
      accessibleIds: mergedIds,
      limit: 10,
    });
    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('persisted always-apply skill row(s) shadowed'),
    );
    warnSpy.mockRestore();
  });

  it('preserves pagination when an always-apply DB page only contains shadowed skills', async () => {
    const root = await makeTempRoot();
    await writeDeploymentSkill(root, {
      skillsDir: 'config/skills',
      name: 'analysis-kit',
      alwaysApply: false,
    });
    await initializeDeploymentSkills({
      projectRoot: root,
      env: { [DEPLOYMENT_SKILLS_DIR_ENV]: 'config/skills' },
    });

    const dbId = new Types.ObjectId();
    const nextId = new Types.ObjectId();
    const dbAuthor = new Types.ObjectId();
    const shadowedUpdatedAt = new Date('2026-01-02T00:00:00.000Z');
    const shadowedSkill = {
      _id: dbId,
      name: 'analysis-kit',
      body: 'persisted duplicate body',
      author: dbAuthor,
    };
    const nextSkill = {
      _id: nextId,
      name: 'db-next',
      body: 'next persisted body',
      author: dbAuthor,
    };
    const shadowedCursor = encodeTestCursor({ _id: dbId, updatedAt: shadowedUpdatedAt });
    const base: DeploymentSkillBaseMethods = {
      listAlwaysApplySkills: jest.fn(async (params) => {
        if (params.cursor) {
          return {
            skills: [nextSkill],
            has_more: false,
            after: null,
          };
        }
        return {
          skills: [shadowedSkill],
          has_more: true,
          after: shadowedCursor,
        };
      }),
    };

    const methods = createDeploymentSkillMethods(base);
    const mergedIds = mergeDeploymentSkillIds([dbId, nextId]);
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => logger);

    const first = await methods.listAlwaysApplySkills?.({
      accessibleIds: mergedIds,
      limit: 1,
    });
    expect(first?.skills).toEqual([]);
    expect(first?.has_more).toBe(true);
    expect(first?.after).toBe(shadowedCursor);

    const second = await methods.listAlwaysApplySkills?.({
      accessibleIds: mergedIds,
      limit: 1,
      cursor: first?.after,
    });
    expect(second?.skills.map((skill) => skill.name)).toEqual(['db-next']);
    expect(second?.has_more).toBe(false);
    expect(base.listAlwaysApplySkills).toHaveBeenNthCalledWith(2, {
      accessibleIds: [dbId, nextId],
      limit: 1,
      cursor: first?.after,
    });
    warnSpy.mockRestore();
  });

  it('waits to return older deployment rows until the DB page boundary advances', async () => {
    const root = await makeTempRoot();
    await writeDeploymentSkill(root, {
      skillsDir: 'config/skills',
      name: 'analysis-kit',
      alwaysApply: false,
      modifiedAt: atDay(-1),
    });
    await initializeDeploymentSkills({
      projectRoot: root,
      env: { [DEPLOYMENT_SKILLS_DIR_ENV]: 'config/skills' },
    });

    const hiddenId = new Types.ObjectId();
    const visibleId = new Types.ObjectId();
    const nextId = new Types.ObjectId();
    const dbAuthor = new Types.ObjectId();
    const hiddenSkill = {
      _id: hiddenId,
      name: 'analysis-kit',
      description: 'A persisted duplicate skill.',
      author: dbAuthor,
      version: 1,
      fileCount: 0,
      updatedAt: atDay(2),
    };
    const visibleSkill = {
      _id: visibleId,
      name: 'db-visible',
      description: 'A visible persisted skill.',
      author: dbAuthor,
      version: 1,
      fileCount: 0,
      updatedAt: atDay(1),
    };
    const nextSkill = {
      _id: nextId,
      name: 'db-next',
      description: 'The next persisted skill.',
      author: dbAuthor,
      version: 1,
      fileCount: 0,
      updatedAt: atDay(0),
    };
    const visibleCursor = encodeTestCursor({
      _id: visibleId,
      updatedAt: visibleSkill.updatedAt,
    });
    const base: DeploymentSkillBaseMethods = {
      listSkillsByAccess: jest.fn(async (params) => {
        if (params.cursor) {
          return {
            skills: [nextSkill],
            has_more: false,
            after: null,
          };
        }
        return {
          skills: [hiddenSkill, visibleSkill],
          has_more: true,
          after: visibleCursor,
        };
      }),
    };

    const methods = createDeploymentSkillMethods(base);
    const mergedIds = mergeDeploymentSkillIds([hiddenId, visibleId, nextId]);
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => logger);

    const first = await methods.listSkillsByAccess?.({
      accessibleIds: mergedIds,
      limit: 2,
    });
    expect(first?.skills.map((skill) => skill.name)).toEqual(['db-visible']);
    expect(first?.has_more).toBe(true);
    expect(first?.after).toBe(visibleCursor);

    const second = await methods.listSkillsByAccess?.({
      accessibleIds: mergedIds,
      limit: 2,
      cursor: first?.after,
    });
    expect(second?.skills.map((skill) => skill.name)).toEqual(['db-next', 'analysis-kit']);
    expect(second?.skills.map((skill) => skill.updatedAt)).toEqual([atDay(0), atDay(-1)]);
    expect(second?.has_more).toBe(false);
    warnSpy.mockRestore();
  });
});

describe('priming a deployment skill', () => {
  it('uploads its files once and reuses the upload on the next prime', async () => {
    const root = await makeTempRoot();
    await writeDeploymentSkill(root, { name: 'analysis-kit' });
    await initializeDeploymentSkills({ projectRoot: root, env: {} });
    const skillId = getDeploymentSkillIds()[0];
    const skill = getDeploymentSkillById(skillId);
    if (!skill) {
      throw new Error('deployment skill did not load');
    }
    const base: DeploymentSkillBaseMethods = {
      listSkillFiles: jest.fn(async () => []),
      updateSkillFileCodeEnvIds: jest.fn(async () => ({ matchedCount: 0, modifiedCount: 0 })),
    };
    const methods = createDeploymentSkillMethods(base);

    const batchUploadCodeEnvFiles = jest.fn(
      async ({ files }: { files: Array<{ filename: string }> }) => ({
        storage_session_id: 'storage-session',
        files: files.map((file, index) => ({ fileId: `file-${index}`, filename: file.filename })),
      }),
    );
    const getSessionInfo = jest.fn(async () => new Date().toISOString());
    const prime = async () =>
      primeSkillFiles({
        skill: { _id: skill._id, name: skill.name, body: skill.body, version: skill.version },
        skillFiles: (await methods.listSkillFiles?.(skillId)) ?? [],
        req: primeRequest(),
        uploadRegistry,
        getStrategyFunctions: () => ({
          getDownloadStream: async (_req: ServerRequest, filepath: string) =>
            getDeploymentSkillDownloadStream(filepath),
        }),
        batchUploadCodeEnvFiles,
        getSessionInfo,
        checkIfActive: () => true,
        updateSkillFileCodeEnvIds: methods.updateSkillFileCodeEnvIds,
      });

    const first = await prime();
    const second = await prime();

    expect(batchUploadCodeEnvFiles).toHaveBeenCalledTimes(1);
    expect(getSessionInfo).toHaveBeenCalledTimes(1);
    expect(second?.storage_session_id).toBe('storage-session');
    expect(second?.files.map((file) => file.name).sort()).toEqual(
      first?.files.map((file) => file.name).sort(),
    );
  });
});

describe('priming a deployment skill from two tenants', () => {
  async function tenantHarness() {
    const root = await makeTempRoot();
    await writeDeploymentSkill(root, { name: 'analysis-kit' });
    await initializeDeploymentSkills({ projectRoot: root, env: {} });
    const skillId = getDeploymentSkillIds()[0];
    const skill = getDeploymentSkillById(skillId);
    if (!skill) {
      throw new Error('deployment skill did not load');
    }
    const base: DeploymentSkillBaseMethods = {
      listSkillFiles: jest.fn(async () => []),
      updateSkillFileCodeEnvIds: jest.fn(async () => ({ matchedCount: 0, modifiedCount: 0 })),
    };
    const methods = createDeploymentSkillMethods(base);
    const uploadedBy: string[] = [];
    const batchUploadCodeEnvFiles = jest.fn(
      async ({ files }: { files: Array<{ filename: string }> }) => {
        const tenant = getTenantId() ?? 'none';
        uploadedBy.push(tenant);
        await new Promise((resolve) => setTimeout(resolve, 10));
        return {
          storage_session_id: `session-${tenant}`,
          files: files.map((file, index) => ({
            fileId: `${tenant}-${index}`,
            filename: file.filename,
          })),
        };
      },
    );
    /** codeapi: a session is readable only by the tenant that uploaded it. */
    const checkedSessions: string[] = [];
    const getSessionInfo = jest.fn(async (ref: CodeEnvRef) => {
      checkedSessions.push(`${getTenantId()}->${ref.storage_session_id}`);
      return ref.storage_session_id === `session-${getTenantId()}`
        ? new Date().toISOString()
        : null;
    });
    const prime = (tenantId: string) =>
      tenantStorage.run({ tenantId }, async () =>
        primeSkillFiles({
          skill: { _id: skill._id, name: skill.name, body: skill.body, version: skill.version },
          skillFiles: (await methods.listSkillFiles?.(skillId)) ?? [],
          req: primeRequest(tenantId),
          uploadRegistry,
          getStrategyFunctions: () => ({
            getDownloadStream: async (_req: ServerRequest, filepath: string) =>
              getDeploymentSkillDownloadStream(filepath),
          }),
          batchUploadCodeEnvFiles,
          getSessionInfo,
          checkIfActive: () => true,
          updateSkillFileCodeEnvIds: methods.updateSkillFileCodeEnvIds,
        }),
      );
    return { prime, uploadedBy, checkedSessions };
  }

  it("reuses each tenant its own upload and never offers it another tenant's", async () => {
    const { prime, uploadedBy, checkedSessions } = await tenantHarness();

    const bdren = await prime('bdren');
    const learn = await prime('learn');
    const bdrenAgain = await prime('bdren');
    const learnAgain = await prime('learn');

    expect(uploadedBy).toEqual(['bdren', 'learn']);
    expect(checkedSessions).toEqual(['bdren->session-bdren', 'learn->session-learn']);
    expect(bdren?.storage_session_id).toBe('session-bdren');
    expect(learn?.storage_session_id).toBe('session-learn');
    expect(bdrenAgain?.storage_session_id).toBe('session-bdren');
    expect(learnAgain?.storage_session_id).toBe('session-learn');
  });

  it("does not share one tenant's in-flight upload with another", async () => {
    const { prime, uploadedBy } = await tenantHarness();

    const [bdren, learn] = await Promise.all([prime('bdren'), prime('learn')]);

    expect(uploadedBy.sort()).toEqual(['bdren', 'learn']);
    expect(bdren?.storage_session_id).toBe('session-bdren');
    expect(learn?.storage_session_id).toBe('session-learn');
  });
});
