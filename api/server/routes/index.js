const accessPermissions = require('./accessPermissions');
const categories = require('./categories');
const adminAuth = require('./admin/auth');
const adminConfig = require('./admin/config');
const adminGlobalConfig = require('./admin/global');
const adminCodeEnvironments = require('./admin/code');
const codeEnvironments = require('./code-environments');
const adminLangfuse = require('./admin/langfuse');
const adminGrants = require('./admin/grants');
const adminGroups = require('./admin/groups');
const adminRoles = require('./admin/roles');
const adminSkills = require('./admin/skills');
const adminUsage = require('./admin/usage');
const adminUsers = require('./admin/users');
const adminAuditLog = require('./admin/audit');
const adminBanner = require('./admin/banner');
const adminKb = require('./admin/kb');
const platformInstitutions = require('./platform/institutions');
const platformKb = require('./platform/kb');
const platformUsers = require('./platform/users');
const platformUsagePackages = require('./platform/usagePackages');
const platformAlerts = require('./platform/alerts');
const platformCosts = require('./platform/costs');
const platformPrices = require('./platform/prices');
const bdren = require('./bdren');
const platformUsageAssignments = require('./platform/usageAssignments');
const platformAgentsCatalog = require('./platform/agentsCatalog');
const adminEvents = require('./admin/events');
const endpoints = require('./endpoints');
const staticRoute = require('./static');
const messages = require('./messages');
const memories = require('./memories');
const presets = require('./presets');
const projects = require('./projects');
const marketplace = require('./marketplace');
const prompts = require('./prompts');
const schedules = require('./schedules');
const events = require('./events');
const ingress = require('./ingress');
const skills = require('./skills');
const exhibits = require('./exhibits');
const artifactShare = require('./artifactShare');
const balance = require('./balance');
const quota = require('./quota');
const actions = require('./actions');
const apiKeys = require('./apiKeys');
const banner = require('./banner');
const browserExtension = require('./browserExtension');
const openapi = require('./openapi');
const search = require('./search');
const reports = require('./reports');
const models = require('./models');
const convos = require('./convos');
const pullRequests = require('./pullRequests');
const backgroundSignIn = require('./backgroundSignIn');
const integrations = require('./integrations');
const traces = require('./traces');
const config = require('./config');
const agents = require('./agents');
const channels = require('./channels');
const roles = require('./roles');
const oauth = require('./oauth');
const files = require('./files');
const phoneUpload = require('./files/phone');
const share = require('./share');
const tags = require('./tags');
const auth = require('./auth');
const keys = require('./keys');
const user = require('./user');
const mcp = require('./mcp');
const rum = require('./rum');
const insights = require('./insights');

module.exports = {
  reports,
  pullRequests,
  backgroundSignIn,
  integrations,
  insights,
  rum,
  mcp,
  auth,
  adminAuth,
  adminConfig,
  adminGlobalConfig,
  adminCodeEnvironments,
  codeEnvironments,
  adminLangfuse,
  adminGrants,
  adminGroups,
  adminRoles,
  adminSkills,
  adminUsage,
  adminUsers,
  adminAuditLog,
  adminBanner,
  adminKb,
  platformInstitutions,
  platformKb,
  platformUsers,
  platformUsagePackages,
  platformAlerts,
  platformCosts,
  platformPrices,
  bdren,
  platformUsageAssignments,
  platformAgentsCatalog,
  adminEvents,
  keys,
  apiKeys,
  user,
  tags,
  roles,
  oauth,
  files,
  phoneUpload,
  share,
  banner,
  browserExtension,
  openapi,
  agents,
  channels,
  convos,
  traces,
  search,
  config,
  models,
  prompts,
  projects,
  marketplace,
  schedules,
  events,
  ingress,
  skills,
  exhibits,
  artifactShare,
  actions,
  presets,
  balance,
  quota,
  messages,
  memories,
  endpoints,
  categories,
  staticRoute,
  accessPermissions,
};
