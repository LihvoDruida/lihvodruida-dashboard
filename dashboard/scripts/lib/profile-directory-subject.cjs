const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const load = require('./load-server-ts.cjs');

// Compile the whole production profiles/catalog modules. Auth permission,
// normalizers, canonical reads and PostgreSQL are real; external APIs throw.
module.exports = function subject(pool, store, groups, mode = 'postgres', profileModule = 'src/lib/profiles.ts') {
  function dependencies(entry) {
    const source = ts.createSourceFile(entry, fs.readFileSync(path.resolve(__dirname, '../..', entry), 'utf8'), ts.ScriptTarget.Latest, true);
    const deps = {};
    for (const node of source.statements) {
      if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) || !node.moduleSpecifier) continue;
      const name = node.moduleSpecifier.text;
      if (name.startsWith('node:')) continue;
      deps[name] = new Proxy({}, { get(_object, key) { return () => { throw Error('Unexpected dependency ' + name + '.' + String(key)); }; } });
    }
    return deps;
  }
  const storage = { getDocumentDb: () => store, hasDocumentDbConfig: () => mode !== 'unconfigured', documentStoreMode: () => mode };
  const values = load('src/lib/values.ts').exports;
  const compat = load('src/lib/db/documentStore.ts', { '@/lib/db/pgPool': pool }).exports;
  const resilience = { resilientRead: (_key, read) => read(), resilientWrite: (_key, write) => write(), clearRuntimeCachedValue() {}, clearRuntimeCachedValuesByPrefix() {} };
  const access = { listAccessGroups: async () => typeof groups === 'function' ? groups() : groups };
  const permissions = load('src/lib/permissions.ts', { '@/lib/accessGroupSchema': { DASHBOARD_PERMISSION_KEYS: [] } }).exports;
  const guildPolicy = load('src/lib/guildNicknamePolicy.ts', { '@/lib/db/documentValues': compat, '@/lib/documentDb': storage, '@/lib/runtimeResilience': resilience, '@/lib/storageAccess': { storageWrite: (_key, _type, write) => write() }, '@/lib/values': values }).exports;
  const raidProgress = load('src/lib/characterRaidProgress.ts').exports;
  const canonical = load('src/lib/characterDataStore.ts', { '@/lib/db/documentValues': compat, '@/lib/documentDb': storage, '@/lib/runtimeResilience': resilience, '@/lib/characterRaidProgress': raidProgress }).exports;
  const deps = { ...dependencies(profileModule), crypto: require('node:crypto'), '@/lib/db/documentValues': compat, '@/lib/documentDb': storage,
    '@/lib/values': values, '@/lib/permissions': permissions, '@/lib/accessGroups': access, '@/lib/guildNicknamePolicy': guildPolicy,
    '@/lib/wowCharacters': load('src/lib/wowCharacters.ts', { crypto: require('node:crypto') }).exports,
    '@/lib/wowRoles': load('src/lib/wowRoles.ts').exports,
    '@/lib/characterDataStore': canonical, '@/lib/characterRaidProgress': raidProgress,
    '@/lib/runtimeResilience': resilience,
    '@/lib/storageAccess': { storageWrite: (_type, _key, writer) => writer() },
    // Pure modules used by the profile normalizers: always the real implementation.
    '@/lib/wowEdition': load('src/lib/wowEdition.ts').exports,
    '@/lib/profileCharacterOrder': load('src/lib/profileCharacterOrder.ts').exports,
    '@/lib/discordNotificationPreferences': load('src/lib/discordNotificationPreferences.ts', { '@/lib/documentDb': storage, '@/lib/db/documentValues': compat, '@/lib/storageAccess': { storageWrite: (_type, _key, writer) => writer() } }).exports,
  };
  const profiles = load(profileModule, deps).exports;
  const directory = load('src/lib/profileDirectory.ts', {
    '@/lib/profiles': profiles, '@/lib/permissions': permissions, '@/lib/accessGroups': access,
    '@/lib/documentDb': storage, '@/lib/db/documentValues': compat, '@/lib/db/pgPool': pool,
  }).exports;
  return { ...directory, normalizers: profiles };
};
