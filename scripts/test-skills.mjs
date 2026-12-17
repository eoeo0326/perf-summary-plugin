import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'perf-skills-')));
const source = path.join(root, 'skills/perf-summary');
const resumeSource = path.join(root, 'skills/resume-builder');
const essaySource = path.join(root, 'skills/essay-writer');
const principles = await readFile(path.join(root, 'docs/resume-writing-principles.md'), 'utf8');
const license = await readFile(path.join(root, 'LICENSE'), 'utf8');
const expectedGuidelines = (await readFile(path.join(source, 'references/report-guidelines.md'), 'utf8')).trimEnd() + '\n\n' + principles;
const npmCli = process.env.npm_execpath;
assert.ok(npmCli, 'Run through npm run test:skills');
const workers = [];
function node(args, cwd, env = {}, input) {
  const result = spawnSync(process.execPath, args, {
    cwd, input, encoding: 'utf8', timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, DISABLE_TELEMETRY: '1', ...env },
  });
  assert.equal(result.status, 0, (result.error?.message ?? '') + result.stderr + result.stdout);
  return result.stdout;
}

try {
  for (const copy of [false, true]) {
    const project = path.join(temp, copy ? '복사 설치' : '링크 설치');
    await mkdir(path.join(project, '.claude'), { recursive: true });
    for (const name of ['perf-summary', 'resume-builder', 'essay-writer']) {
      const install = node([npmCli, 'exec', '--offline', '--prefix', root, '--', 'skills', 'add', root,
        '--skill', name, '-a', 'claude-code', '-a', 'codex', '-y', ...(copy ? ['--copy'] : [])], project);
      assert.ok(!/Failed to install/.test(install), install);
      for (const agent of ['.claude', '.agents']) {
        const installed = path.join(project, agent, 'skills', name);
        assert.equal(await readFile(path.join(installed, 'references/resume-writing-principles.md'), 'utf8'), principles);
      }
    }
    for (const agent of ['.claude', '.agents']) {
      const installed = path.join(project, agent, 'skills/perf-summary');
      assert.equal(await readFile(path.join(installed, 'SKILL.md'), 'utf8'), await readFile(path.join(source, 'SKILL.md'), 'utf8'));
      for (const resource of ['scripts/perf-summary.mjs', 'references/report-guidelines.md', 'references/cli.md', 'LICENSE', 'THIRD_PARTY_NOTICES.txt']) {
        assert.ok((await lstat(path.join(installed, resource))).isFile(), resource);
      }
      const script = path.join(installed, 'scripts/perf-summary.mjs');
      const context = JSON.parse(node([script, 'get_report_context', '--input', '{"mode":"year"}'], project));
      assert.equal(context.guidelines, expectedGuidelines);
      const installedResume = path.join(project, agent, 'skills/resume-builder');
      assert.equal(await readFile(path.join(installedResume, 'SKILL.md'), 'utf8'), await readFile(path.join(resumeSource, 'SKILL.md'), 'utf8'));
      for (const resource of ['references/output-guide.md', 'agents/openai.yaml', 'scripts/render-resume.mjs', 'LICENSE', 'THIRD_PARTY_NOTICES.txt']) {
        assert.ok((await lstat(path.join(installedResume, resource))).isFile(), resource);
      }
      const installedEssay = path.join(project, agent, 'skills/essay-writer');
      assert.equal(await readFile(path.join(installedEssay, 'SKILL.md'), 'utf8'), await readFile(path.join(essaySource, 'SKILL.md'), 'utf8'));
      assert.equal(await readFile(path.join(installedEssay, 'LICENSE'), 'utf8'), license);
      for (const resource of ['references/local-profile.md', 'references/writing-guide.md', 'agents/openai.yaml', 'scripts/essay-tools.mjs']) {
        assert.ok((await lstat(path.join(installedEssay, resource))).isFile(), resource);
      }
    }

    // Move only the installed skill to an unrelated directory with no package.json,
    // node_modules, repository files or MCP configuration in its ancestry.
    const standalone = path.join(temp, copy ? 'standalone copy' : 'standalone link');
    await cp(path.join(project, '.agents/skills/perf-summary'), standalone, { recursive: true, dereference: true });
    const working = path.join(temp, copy ? '보고서 작업 2' : '보고서 작업 1');
    await mkdir(working);
    const resumeStandalone = path.join(temp, copy ? 'resume standalone copy' : 'resume standalone link');
    await cp(path.join(project, '.agents/skills/resume-builder'), resumeStandalone, { recursive: true, dereference: true });
    assert.equal(await readFile(path.join(resumeStandalone, 'references/resume-writing-principles.md'), 'utf8'), principles);
    const markdown = '# 가상 지원자\n\n> 생성 일시: 2030-02-03 09:10:11 (Asia/Seoul)\n\n## 핵심 기여\n\n- 통신 멈춤을 분석하고 전용 갱신 경로로 해결했습니다.\n';
    const resumeInput = path.join(working, '가상 이력서.md'), resumeOutput = path.join(working, '가상 이력서.html');
    await writeFile(resumeInput, markdown);
    const renderer = path.join(resumeStandalone, 'scripts/render-resume.mjs');
    assert.equal(JSON.parse(node([renderer, '--input', resumeInput, '--output', resumeOutput], working)).written, true);
    const html = await readFile(resumeOutput, 'utf8');
    assert.ok(html.includes('생성 일시: 2030-02-03 09:10:11 (Asia/Seoul)'));
    assert.ok(html.includes('통신 멈춤을 분석하고 전용 갱신 경로로 해결했습니다.'));
    assert.equal(await readFile(resumeInput, 'utf8'), markdown);
    const disabled = path.join(working, '생성하지 않음.html');
    assert.equal(JSON.parse(node([renderer, '--no-html', '--input', path.join(working, '없음.md'), '--output', disabled], working)).reason, 'html_disabled');
    await assert.rejects(lstat(disabled), { code: 'ENOENT' });
    await rm(resumeInput);
    await rm(resumeOutput);

    const essayStandalone = path.join(temp, copy ? 'essay standalone copy' : 'essay standalone link');
    await cp(path.join(project, '.agents/skills/essay-writer'), essayStandalone, { recursive: true, dereference: true });
    const essayTools = path.join(essayStandalone, 'scripts/essay-tools.mjs');
    const profilePath = path.join(temp, copy ? 'essay-profile-copy' : 'essay-profile-link', 'profile.json');
    const essayEnv = { ESSAY_WRITER_PROFILE: profilePath };
    const essay = (command, input, cwd = working) => JSON.parse(node(
      [essayTools, command, ...(input === undefined ? [] : ['--input', '-'])],
      cwd, essayEnv, input === undefined ? undefined : JSON.stringify(input),
    ));
    assert.deepEqual(essay('status'), { registered: false, profilePath });
    await assert.rejects(lstat(profilePath), { code: 'ENOENT' });
    const initial = '서비스가 하는 일을 한 문장으로 설명한다.';
    const saved = '발견한 문제와 대응을 이어 쓴다.';
    assert.deepEqual(essay('register', {
      resumes: ['가상 이력서.md'], evidence: ['가상 성과 기록'], preferences: [initial],
    }), { added: [initial] });
    assert.deepEqual(essay('status'), { registered: true, profilePath });
    assert.deepEqual(essay('save-feedback', {
      preferences: [initial.replace(' ', '  '), saved, saved],
    }), { added: [saved] });
    assert.deepEqual(essay('save-feedback', { preferences: [saved] }), { added: [] });
    assert.deepEqual(essay('read', undefined, project).profile, {
      resumes: [path.join(working, '가상 이력서.md')],
      evidence: [path.join(working, '가상 성과 기록')],
      preferences: [initial, saved],
    });
    const essayText = '가 나\r\n🙂';
    for (const [newlines, characters, utf16CodeUnits, utf8Bytes] of [
      ['preserve', 6, 7, 13],
      ['lf', 5, 6, 12],
    ]) {
      assert.deepEqual(JSON.parse(node([
        essayTools, 'count', '--input', '-', '--newlines', newlines,
      ], working, essayEnv, essayText)), { characters, utf16CodeUnits, utf8Bytes, newlines });
    }

    const script = path.join(standalone, 'scripts/perf-summary.mjs');
    const runtime = path.join(temp, copy ? 'runtime-copy' : 'runtime-link');
    const env = { PERF_SUMMARY_RUNTIME_DIR: runtime };
    workers.push({ script, working, env });
    const call = (method, input = {}) => JSON.parse(node([script, method, '--input', '-'], working, env, JSON.stringify(input)));
    for (const [flags, expected] of [
      [['--year', '2025', '--org', 'acme'], 13],
      [['--month', '2025-03', '--repo', 'acme/app', '--output', './reports/march.md'], 1],
      [['--since', '2025-03', '--until', '2025-06', '--account', 'alice,bob'], 1],
      [['--since', '2025', '--until', '2025'], 1],
    ]) {
      const plan = JSON.parse(node([script, 'plan', ...flags], working, env));
      assert.equal(plan.reports.length, expected);
      if (flags.includes('--output')) assert.equal(plan.reports[0].absolutePath, path.join(working, 'reports/march.md'));
    }
    for (const flags of [['--dry-run'], ['--output', 'none']]) {
      assert.equal(JSON.parse(node([script, 'plan', '--year', '2025', ...flags], working, env)).preview, true);
      assert.deepEqual(await readdir(working), []);
    }
    const start = call('collect_activity', { year: '9998' });
    let result;
    for (let i = 0; i < 20; i++) {
      result = call('get_activity', { collectionId: start.collectionId });
      if (result.status !== 'running') break;
      await delay(100);
    }
    assert.equal(result.complete, true);
    assert.deepEqual(result.period.reports, []);
    assert.equal(call('cancel_collection', { collectionId: start.collectionId }).cancellationRequested, false);
    const absolutePath = path.join(working, 'PerformanceSummary', '検証 한글', 'report.md');
    assert.equal(call('write_report', { absolutePath, markdown: '# 설치 검증\n' }).written, true);
    assert.equal(await readFile(absolutePath, 'utf8'), '# 설치 검증\n');
    assert.equal(call('write_report', { absolutePath, markdown: '# 충돌\n' }).reason, 'exists');
    const connection = JSON.parse(await readFile(path.join(runtime, 'connection.json'), 'utf8'));
    assert.deepEqual(Object.keys(connection).sort(), ['endpoint', 'token']);
    const files = await readdir(runtime);
    assert.ok(files.every(name => ['ipc', 'connection.json'].includes(name)), files.join(','));
  }
  // Exercise Git's real checkout filters, including Windows-style CRLF defaults.
  // Use the index snapshot without modifying the user's checkout or index.
  const checkout = path.join(temp, 'CRLF checkout');
  await mkdir(checkout);
  const converted = spawnSync('git', ['-c', 'core.autocrlf=true', 'checkout-index', '--all',
    '--prefix=' + checkout.replace(/\\/g, '/') + '/'], {
    cwd: root, encoding: 'utf8', timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
  });
  assert.equal(converted.status, 0, converted.stderr);
  await symlink(path.join(root, 'node_modules'), path.join(checkout, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir');
  node(['scripts/build-skill.mjs', '--check'], checkout);
  console.log('Generated bundles and shared principles verified after a core.autocrlf=true checkout.');
  console.log('All three skills installed for Claude Code and Codex (symlink and copy); shared principles, standalone resume output and essay profiles verified.');
  console.log('Standalone bundle, three report modes, filters, previews, IPC collection and report writes verified without MCP or repository dependencies.');
} finally {
  for (const { script, working, env } of workers) {
    node([script, '--stop-worker'], working, env);
  }
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
