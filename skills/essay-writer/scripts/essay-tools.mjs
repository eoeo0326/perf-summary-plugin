import { mkdir, mkdtemp, open, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const configHome = process.env.XDG_CONFIG_HOME && path.isAbsolute(process.env.XDG_CONFIG_HOME)
  ? process.env.XDG_CONFIG_HOME
  : path.join(homedir(), '.config');
const profilePath = path.resolve(
  process.env.ESSAY_WRITER_PROFILE || path.join(configHome, 'perf-summary', 'essay-writer.json'),
);
const fields = ['resumes', 'evidence', 'preferences'];
const emptyProfile = { resumes: [], evidence: [], preferences: [] };

async function readInput(file) {
  if (file !== '-') return readFile(file, 'utf8');
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

function parseData(text, allowedFields) {
  const data = JSON.parse(text);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('입력은 JSON 객체여야 합니다.');
  }
  for (const [key, values] of Object.entries(data)) {
    if (!allowedFields.includes(key)) throw new Error(`지원하는 항목은 ${allowedFields.join(', ')}입니다.`);
    if (!Array.isArray(values) || values.some(value => typeof value !== 'string' || !value.trim())) {
      throw new Error(`${key}는 비어 있지 않은 문자열의 배열이어야 합니다.`);
    }
    data[key] = values.map(value => value.trim());
  }
  return data;
}

async function readProfile() {
  try {
    return { ...emptyProfile, ...parseData(await readFile(profilePath, 'utf8'), fields) };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function writeProfile(profile) {
  const temporaryDirectory = await mkdtemp(path.join(path.dirname(profilePath), '.essay-writer-'));
  const temporaryFile = path.join(temporaryDirectory, 'profile.json');
  try {
    await writeFile(temporaryFile, JSON.stringify(profile, null, 2) + '\n', { mode: 0o600 });
    await rename(temporaryFile, profilePath);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

async function updateProfile(update) {
  await mkdir(path.dirname(profilePath), { recursive: true, mode: 0o700 });
  const lockPath = profilePath + '.lock';
  const lock = await open(lockPath, 'wx', 0o600).catch(error => {
    if (error.code === 'EEXIST') throw new Error('로컬 프로필을 다른 작업에서 수정 중입니다. 작업이 끝난 뒤 다시 시도해 주세요.');
    throw error;
  });
  try {
    const current = await readProfile();
    const { profile, added } = update(current ?? emptyProfile);
    if (JSON.stringify(current) !== JSON.stringify(profile)) await writeProfile(profile);
    return { added };
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

function mergePreferences(current, incoming) {
  const key = value => value.normalize('NFC').replace(/\s+/gu, ' ');
  const known = new Set(current.map(key));
  const added = [];
  for (const value of incoming) {
    const normalized = key(value);
    if (!known.has(normalized)) {
      known.add(normalized);
      added.push(value);
    }
  }
  return added;
}

function resolveSource(value) {
  return value.startsWith('~/') ? path.resolve(homedir(), value.slice(2)) : path.resolve(value);
}

async function saveProfile(command, input) {
  const register = command === 'register';
  const data = parseData(await readInput(input), register ? fields : ['preferences']);
  if (register && Object.keys(data).length === 0) throw new Error('등록할 항목을 한 개 이상 입력해 주세요.');
  if (!register && (!data.preferences || data.preferences.length === 0)) return { added: [] };
  return updateProfile(current => {
    const added = mergePreferences(current.preferences, data.preferences ?? []);
    const profile = {
      resumes: data.resumes?.map(resolveSource) ?? current.resumes,
      evidence: data.evidence?.map(resolveSource) ?? current.evidence,
      preferences: [...current.preferences, ...added],
    };
    return { profile, added };
  });
}

async function profileStatus() {
  try {
    const info = await stat(profilePath);
    if (!info.isFile()) throw new Error('로컬 프로필 경로에 파일을 지정해 주세요.');
    return { registered: true, profilePath };
  } catch (error) {
    if (error.code === 'ENOENT') return { registered: false, profilePath };
    throw error;
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'status' || command === 'read') {
    parseArgs({ args });
    return command === 'status' ? profileStatus() : { profile: await readProfile(), profilePath };
  }
  if (!['register', 'save-feedback', 'count'].includes(command)) {
    throw new Error('사용할 명령을 지정해 주세요. status, read, register, save-feedback, count');
  }
  const options = { input: { type: 'string' } };
  if (command === 'count') options.newlines = { type: 'string', default: 'preserve' };
  const { values } = parseArgs({ args, options });
  if (!values.input) throw new Error('--input에 파일 경로 또는 표준 입력(-)을 지정해 주세요.');
  if (command !== 'count') return saveProfile(command, values.input);

  const mode = values.newlines;
  if (!['preserve', 'lf', 'crlf'].includes(mode)) throw new Error('--newlines에는 preserve, lf, crlf를 사용할 수 있습니다.');
  const input = await readInput(values.input);
  const text = mode === 'preserve' ? input : input.replace(/\r\n|\r|\n/gu, mode === 'lf' ? '\n' : '\r\n');
  return {
    characters: Array.from(text).length,
    utf16CodeUnits: text.length,
    utf8Bytes: Buffer.byteLength(text, 'utf8'),
    newlines: mode,
  };
}

try {
  console.log(JSON.stringify(await main()));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
