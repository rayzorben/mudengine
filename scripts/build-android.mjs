/**
 * Builds the Android app, `android/`, into `out/android/mudengine.apk`, signed
 * (`npm run build:android`). No Gradle: aapt2, javac, d8, zipalign, apksigner.
 *
 * The SDK is `ANDROID_HOME`, else `~/.cache/android-build/sdk`, with
 * `platforms;android-35` and `build-tools;35.0.0`; the JDK is `JAVA_HOME`, else
 * `~/.cache/android-build/jdk`, else PATH's. The icon is `resources/icon.png`
 * through ImageMagick. The key is `~/.config/mudengine-android/release.jks`,
 * its password the `MUDENGINE_KEYSTORE_PASSWORD` line of `keystore.env` beside
 * it; neither is in the repo, and the password reaches apksigner by environment.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const PLATFORM = 'android-35';
const BUILD_TOOLS = '35.0.0';
const MIN_SDK = '26';
const TARGET_SDK = '35';
const APK = 'mudengine.apk';

/** Launcher icon sizes in pixels per density: the legacy icon at 48dp, the adaptive foreground at 108dp. */
const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
/** The adaptive icon's mask keeps a 66dp circle of the 108dp layer; the round logo sits inside it. */
const FOREGROUND_SHARE = 0.6;

const root = process.cwd();
const source = path.join(root, 'android');
const out = path.join(root, 'out', 'android');
const cache = path.join(homedir(), '.cache', 'android-build');
const keyHome = path.join(homedir(), '.config', 'mudengine-android');

const fail = (message) => {
  console.error(`build-android: ${message}`);
  process.exit(1);
};

const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(cache, 'sdk');
const tools = path.join(sdk, 'build-tools', BUILD_TOOLS);
const androidJar = path.join(sdk, 'platforms', PLATFORM, 'android.jar');
if (!existsSync(tools) || !existsSync(androidJar)) {
  fail(
    `no build-tools;${BUILD_TOOLS} or platforms;${PLATFORM} under ${sdk}; install them with sdkmanager`
  );
}
const javaHome =
  process.env.JAVA_HOME || (existsSync(path.join(cache, 'jdk')) ? path.join(cache, 'jdk') : null);
const jdk = (name) => (javaHome === null ? name : path.join(javaHome, 'bin', name));
const tool = (name) => path.join(tools, name);
// d8 and apksigner are shell wrappers that run the `java` on PATH.
const javaEnv =
  javaHome === null
    ? process.env
    : {
        ...process.env,
        JAVA_HOME: javaHome,
        PATH: [path.join(javaHome, 'bin'), process.env.PATH].join(path.delimiter)
      };

/** One step; its own output says what went wrong, so a failure names only the step. */
const run = (command, args, options = {}) => {
  try {
    execFileSync(command, args, {
      stdio: ['ignore', 'inherit', 'inherit'],
      env: javaEnv,
      ...options
    });
  } catch (error) {
    fail(`${path.basename(command)} ${args[0]} failed (${error.status ?? error.code})`);
  }
};

/** The password from `keystore.env`, never printed. */
const keystorePassword = () => {
  const file = path.join(keyHome, 'keystore.env');
  if (!existsSync(file) || !existsSync(path.join(keyHome, 'release.jks'))) {
    fail(`no release.jks and keystore.env in ${keyHome}; make the key with keytool -genkeypair`);
  }
  const line = readFileSync(file, 'utf8')
    .split('\n')
    .find((entry) => entry.startsWith('MUDENGINE_KEYSTORE_PASSWORD='));
  if (line === undefined) fail(`${file} has no MUDENGINE_KEYSTORE_PASSWORD line`);
  return line.slice('MUDENGINE_KEYSTORE_PASSWORD='.length).trim();
};

const filesUnder = (dir, suffix) =>
  readdirSync(dir, { recursive: true })
    .map((entry) => path.join(dir, entry))
    .filter((file) => file.endsWith(suffix) && statSync(file).isFile());

/** The launcher icons, made from the desktop icon so there is one picture to change. */
const makeIcons = (into) => {
  const icon = path.join(root, 'resources', 'icon.png');
  for (const [density, scale] of Object.entries(DENSITIES)) {
    const folder = path.join(into, `mipmap-${density}`);
    mkdirSync(folder, { recursive: true });
    const legacy = Math.round(48 * scale);
    const layer = Math.round(108 * scale);
    const logo = Math.round(layer * FOREGROUND_SHARE);
    run('magick', [icon, '-resize', `${legacy}x${legacy}`, path.join(folder, 'ic_launcher.png')]);
    run('magick', [
      icon,
      '-resize',
      `${logo}x${logo}`,
      '-background',
      'none',
      '-gravity',
      'center',
      '-extent',
      `${layer}x${layer}`,
      path.join(folder, 'ic_launcher_foreground.png')
    ]);
  }
};

const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const versionCode = execFileSync('git', ['rev-list', '--count', 'HEAD'], {
  encoding: 'utf8'
}).trim();

rmSync(out, { recursive: true, force: true });
const icons = path.join(out, 'icons');
const gen = path.join(out, 'gen');
const classes = path.join(out, 'classes');
const dex = path.join(out, 'dex');
for (const dir of [icons, gen, classes, dex]) mkdirSync(dir, { recursive: true });

makeIcons(icons);
run(tool('aapt2'), ['compile', '--dir', path.join(source, 'res'), '-o', path.join(out, 'res.zip')]);
run(tool('aapt2'), ['compile', '--dir', icons, '-o', path.join(out, 'icons.zip')]);
const unaligned = path.join(out, 'unaligned.apk');
run(tool('aapt2'), [
  'link',
  '-I',
  androidJar,
  '--manifest',
  path.join(source, 'AndroidManifest.xml'),
  '--min-sdk-version',
  MIN_SDK,
  '--target-sdk-version',
  TARGET_SDK,
  '--version-code',
  versionCode,
  '--version-name',
  version,
  '--java',
  gen,
  '-o',
  unaligned,
  path.join(out, 'res.zip'),
  path.join(out, 'icons.zip')
]);

const sources = [...filesUnder(path.join(source, 'src'), '.java'), ...filesUnder(gen, '.java')];
run(jdk('javac'), [
  '-source',
  '8',
  '-target',
  '8',
  '-Xlint:-options',
  '-encoding',
  'UTF-8',
  '-bootclasspath',
  // android.jar has no LambdaMetafactory; d8 rewrites the lambdas javac emits against the stubs.
  [androidJar, tool('core-lambda-stubs.jar')].join(path.delimiter),
  '-d',
  classes,
  ...sources
]);
run(tool('d8'), [
  '--release',
  '--min-api',
  MIN_SDK,
  '--lib',
  androidJar,
  '--output',
  dex,
  ...filesUnder(classes, '.class')
]);
// aapt adds the dex under its bare name, so it runs from the dex folder.
run(tool('aapt'), ['add', unaligned, 'classes.dex'], {
  cwd: dex,
  stdio: ['ignore', 'ignore', 'inherit']
});

const aligned = path.join(out, 'aligned.apk');
run(tool('zipalign'), ['-p', '-f', '4', unaligned, aligned]);
const apk = path.join(out, APK);
run(
  tool('apksigner'),
  [
    'sign',
    '--ks',
    path.join(keyHome, 'release.jks'),
    '--ks-pass',
    'env:MUDENGINE_KEYSTORE_PASSWORD',
    '--out',
    apk,
    aligned
  ],
  { env: { ...javaEnv, MUDENGINE_KEYSTORE_PASSWORD: keystorePassword() } }
);
run(tool('apksigner'), ['verify', apk]);

console.log(
  `build-android: ${path.relative(root, apk)}, ${version} (${versionCode}), ${statSync(apk).size} bytes`
);
