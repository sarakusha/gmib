const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const test = require('node:test');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
function readConfig(profile, modulePath = './scripts/build-profile.cjs') {
  const env = { ...process.env };
  if (profile) env.GMIB_BUILD_PROFILE = profile;
  else delete env.GMIB_BUILD_PROFILE;
  const output = execFileSync(
    process.execPath,
    ['-p', `JSON.stringify(require('${modulePath}'))`],
    {
      cwd: root,
      env,
      encoding: 'utf8',
      stdio: 'pipe',
    },
  );
  return JSON.parse(output);
}

test('main uses the installed Electron targets and its own output', () => {
  assert.deepEqual(readConfig(), {
    channel: 'main',
    outDir: 'dist',
    ...require('../.electron-vendors.cache.json'),
  });
  assert.throws(() => readConfig('win-7'), /Unknown GMIB build profile/);
  assert.throws(() => readConfig('main', './scripts/win7/builder.cjs'), /dist:win7/);
});

test('win7 packages only its own bundles under the regular runtime paths', () => {
  assert.deepEqual(readConfig('win7'), {
    channel: 'win7',
    outDir: 'dist-win7',
    node: '24',
    chrome: '152',
  });
  const config = readConfig('win7', './scripts/win7/builder.cjs');
  assert.equal(config.files.includes('packages/**/dist/**'), false);
  for (const pkg of ['main', 'preload', 'renderer']) {
    const mapping = config.files.find(file => file.to === `packages/${pkg}/dist`);
    assert.equal(mapping.from, `packages/${pkg}/dist-win7`);
  }
  assert.equal(config.directories.output, 'dist/win7');
  assert.equal(config.extraMetadata.gmibUpdateChannel, 'win7');
  assert.equal(config.extraMetadata.productName, 'gmib-win7');
  assert.equal(config.publish, null);
  assert.equal(config.nsis.differentialPackage, false);
  assert.match(config.nsis.artifactName, /-win7-x64\.exe$/);
});

test('Mac Intel uses main Electron with isolated bundles, x64 dependencies and no updater', () => {
  const builder = './scripts/mac-intel/builder.cjs';
  assert.throws(() => readConfig('main', builder), /dist:mac-intel/);
  assert.throws(() => readConfig('win7', builder), /dist:mac-intel/);
  assert.deepEqual(readConfig('mac-intel'), {
    channel: 'mac-intel',
    outDir: 'dist-mac-intel',
    ...require('../.electron-vendors.cache.json'),
  });
  const config = readConfig('mac-intel', builder);
  assert.equal(config.files.includes('packages/**/dist/**'), false);
  for (const pkg of ['main', 'preload', 'renderer']) {
    const mapping = config.files.find(file => file.to === `packages/${pkg}/dist`);
    assert.equal(mapping.from, `packages/${pkg}/dist-mac-intel`);
  }
  assert.ok(config.files.includes('!node_modules/sqlite3/build/Release/node_sqlite3.node'));
  assert.equal(config.directories.output, 'dist/mac-intel');
  assert.equal(config.extraMetadata.gmibUpdateChannel, 'mac-intel');
  assert.equal(config.publish, null);
  assert.deepEqual(config.mac.target, ['dmg']);
  assert.equal(config.dmg.writeUpdateInfo, false);
  assert.match(config.dmg.artifactName, /-mac-intel\.dmg$/);
});
