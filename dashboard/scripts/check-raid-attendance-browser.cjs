// Optional real-browser suite. Requires playwright + esbuild and an installed Chromium.
// MISTBLOSSOM_QA_MODULES, MISTBLOSSOM_QA_CHROMIUM and MISTBLOSSOM_QA_OUTPUT override local tooling/output.
//
// Raid attendance changes only through Discord; the website route answers 410.
// The website side is the raid page (read-only attendance with a Discord link),
// its live status and the member's own reminder preference. The raid page is
// rendered by the production server components; the two client components run live.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), http = require('node:http'), os = require('node:os');
const { once } = require('node:events');
const root = path.resolve(__dirname, '..');
const moduleRoots = [process.env.MISTBLOSSOM_QA_MODULES || root, root];
const { chromium } = require(require.resolve('playwright', { paths: moduleRoots }));
const esbuild = require(require.resolve('esbuild', { paths: moduleRoots }));
const output = process.env.MISTBLOSSOM_QA_OUTPUT || fs.mkdtempSync(path.join(os.tmpdir(), 'raid-attendance-'));
fs.mkdirSync(output, { recursive: true });
const file = name => path.join(output, name);

fs.writeFileSync(file('link.tsx'), 'export default function Link({children,prefetch,...props}){return <a {...props}>{children}</a>}');
fs.writeFileSync(file('navigation.ts'), "const router={refresh(){(window as any).refreshes++}};export const useRouter=()=>router;export const usePathname=()=>'/raids/fixture00';");
// The marker package is supplied by Next; the browser bundle deliberately has no
// stub, so a server module leaking into a client component fails this suite.
fs.writeFileSync(file('server-only.ts'), 'export {};');
fs.writeFileSync(file('server.tsx'), `
import {renderToStaticMarkup} from 'react-dom/server';
import Container from '@/components/page/PageContainer';import Overview from '@/components/raids/RaidOverview';import Manage from '@/components/raids/RaidManageActions';
import {RosterSideList} from '@/components/raids/RaidRoster';
export const render=({raid,canManage,canSeeRoster}:any)=>renderToStaticMarkup(<Container label="Сторінка рейду"><Overview raid={raid} showRosterDetails={canSeeRoster} showMemberItemLevels={canManage} showBenchPriorityMarkers={canManage} manageActions={canManage?<Manage raid={raid}/>:null}/>{canSeeRoster?<RosterSideList raid={raid} showItemLevel={canManage} showBenchPriorityMarkers={canManage}/>:null}</Container>);
`);
fs.writeFileSync(file('entry.tsx'), `
import {createRoot} from 'react-dom/client';
import Live from '@/components/RaidLiveSync';import Reminder from '@/components/RaidReminderPreferenceControls';import PageSync from '@/components/DashboardLivePageSync';
const w=window as any;w.refreshes=0;w.toasts=[];
window.addEventListener('dashboard:toast',(event:any)=>w.toasts.push(event.detail));
const root=createRoot(document.getElementById('app')!);
w.show=(revision='r1')=>root.render(<><PageSync/><Live raidId="fixture00" initialRevision={revision}/><Reminder/><label>Примітка<input id="note"/></label></>);
w.show();
`);

const member = (index, patch = {}) => ({
  discordId: String(100000000000000000n + BigInt(index)), discordName: 'Учасник ' + index, characterName: 'Герой' + index,
  realmName: 'Silvermoon', className: 'Druid', activeSpecName: 'Balance', status: 'going', role: 'dps', itemLevel: 700 + index,
  signupNumber: index, createdAt: '2099-01-01T00:00:00Z', ...patch,
});
const baseRaid = {
  id: 'fixture00', title: 'Тестовий рейд', difficulty: 'heroic', date: '2099-10-15', time: '20:00', description: 'Опис рейду',
  createdByDiscordId: '111111111111111111', createdByName: 'Рейд-лідер', consumables: 'own', lootMode: 'ms-os', maxPlayers: 10,
  composition: { tanks: 2, healers: 2, dps: 6 }, status: 'published', messageUrl: 'https://discord.com/channels/1/2/3',
  signups: [member(1, { role: 'tank' }), member(2, { role: 'healer' }), member(3), member(4, { status: 'late' })],
};
const views = {
  member: { raid: baseRaid, canManage: false, canSeeRoster: true },
  limited: { raid: baseRaid, canManage: false, canSeeRoster: false },
  manager: { raid: baseRaid, canManage: true, canSeeRoster: true },
  unpublished: { raid: { ...baseRaid, status: 'draft', messageUrl: null }, canManage: true, canSeeRoster: true },
  closed: { raid: { ...baseRaid, status: 'closed' }, canManage: true, canSeeRoster: true },
  full: { raid: { ...baseRaid, signups: Array.from({ length: 11 }, (_, i) => member(i + 1, { role: i < 2 ? 'tank' : i < 4 ? 'healer' : 'dps' })) }, canManage: false, canSeeRoster: true },
};

let passed = 0; const scenarios = [], errors = [];
async function check(name, run) { await run(); passed++; scenarios.push(name); console.log('PASS', name); }

(async () => {
  const shared = { bundle: true, jsx: 'automatic', tsconfig: path.join(root, 'tsconfig.json'), nodePaths: [path.join(root, 'node_modules')], alias: { 'next/link': file('link.tsx'), 'next/navigation': file('navigation.ts') }, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error' };
  await Promise.all([
    esbuild.build({ ...shared, alias: { ...shared.alias, 'server-only': file('server-only.ts') }, entryPoints: [file('server.tsx')], outfile: file('server.cjs'), platform: 'node', format: 'cjs', external: ['pg-native', 'sharp'] }),
    esbuild.build({ ...shared, entryPoints: [file('entry.tsx')], outfile: file('app.js') }),
  ]);
  const { render } = require(file('server.cjs'));
  const css = [...fs.readFileSync(path.join(root, 'src/app/layout.tsx'), 'utf8').matchAll(/import "\.\/styles\/([^"]+\.css)";/g)].map(m => fs.readFileSync(path.join(root, 'src/app/styles', m[1]), 'utf8')).join('\n') + '\n' + fs.readFileSync(file('server.css'), 'utf8');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://qa.test');
    if (url.pathname === '/app.js') { res.setHeader('content-type', 'text/javascript'); return res.end(fs.readFileSync(file('app.js'))); }
    if (url.pathname === '/style.css') { res.setHeader('content-type', 'text/css'); return res.end(css); }
    if (url.pathname !== '/') { res.statusCode = 404; return res.end(); }
    const view = views[url.searchParams.get('view')];
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><html lang="uk"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><body>' + (view ? render(view) : '<main id="app" class="container"></main><script src="/app.js"></script>') + '</body></html>');
  });
  server.unref(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: process.env.MISTBLOSSOM_QA_CHROMIUM || undefined, args: ['--no-sandbox', '--disable-gpu', '--no-zygote', '--disable-dev-shm-usage'], headless: true });
  let page;
  async function open(query = '') {
    if (page) await page.close();
    page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*.{png,webp,avif,jpg}', route => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }));
    await page.goto(origin + '/' + query);
  }
  const view = name => open('?view=' + name);

  // Controlled API for the two client components.
  let api;
  async function client(patch = {}) {
    api = { stored: false, read: 'ok', write: 'ok', reads: 0, writes: [], snapshot: { ok: true, revision: 'r1', roster: 3, capacity: 10 }, snapshots: 0, snapshotStatus: 200, ...patch };
    if (page) await page.close();
    page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on('pageerror', error => errors.push(error.message));
    await page.clock.install();
    await page.route('**/api/**', async route => {
      const request = route.request(), { pathname } = new URL(request.url());
      if (pathname === '/api/raids/fixture00/snapshot') { api.snapshots++; return route.fulfill({ status: api.snapshotStatus, json: api.snapshot }); }
      assert.equal(pathname, '/api/profile/notifications', 'unexpected request ' + pathname);
      const mode = request.method() === 'POST' ? api.write : api.read;
      if (request.method() === 'POST') api.writes.push(request.postDataJSON()); else api.reads++;
      if (mode === 'hang') return;
      if (mode === 'html') return route.fulfill({ contentType: 'text/html', body: '<html>Login</html>' });
      if (mode === 'fail') return route.fulfill({ status: 409, json: { error: 'conflict' } });
      if (request.method() === 'POST') api.stored = request.postDataJSON().enabled;
      return route.fulfill({ json: { enabled: api.stored } });
    });
    await page.goto(origin);
  }
  const box = () => page.getByRole('checkbox', { name: 'Нагадати в особисті за 15 хвилин' });
  const save = () => page.getByRole('button', { name: 'Зберегти', exact: true });
  const live = () => page.locator('.raid-live-sync');

  try {
    await view('member');
    await check('raid page sends attendance to Discord and offers no website signup', async () => {
      const link = page.getByRole('link', { name: /Відкрити оголошення в Discord/ });
      assert.equal(await link.getAttribute('href'), baseRaid.messageUrl);
      assert.equal(await link.getAttribute('target'), '_blank'); assert.match(await link.getAttribute('rel'), /noopener/);
      assert.equal(await page.locator('form, dialog, input, select, button').count(), 0);
    });
    await check('roster is visible while item levels stay with raid managers', async () => {
      assert.ok(await page.getByText('Герой1').count() > 0);
      assert.equal((await page.locator('main').innerText()).includes('701'), false);
      await view('manager'); assert.ok((await page.locator('main').innerText()).includes('701'));
    });
    await view('limited');
    await check('a viewer without roster access receives no member names', async () => {
      assert.equal((await page.content()).includes('Герой1'), false); assert.equal((await page.content()).includes('Учасник 1'), false);
      assert.equal(await page.getByRole('link', { name: /Відкрити оголошення в Discord/ }).count(), 1);
    });
    await view('unpublished');
    await check('an unpublished raid explains the missing announcement and can only be deleted as a draft', async () => {
      await page.getByRole('strong').filter({ hasText: 'Оголошення очікується' }).waitFor();
      assert.equal(await page.getByRole('link', { name: /Відкрити оголошення/ }).count(), 0);
      await page.locator('summary').filter({ hasText: 'Керування' }).click();
      assert.equal(await page.getByRole('button', { name: 'Видалити чернетку' }).isVisible(), true);
      assert.equal(await page.getByRole('button', { name: 'Закрити рейд' }).count(), 0);
    });
    await view('closed');
    await check('a closed raid is read-only and cannot be closed twice', async () => {
      await page.getByRole('strong').filter({ hasText: 'Запис закрито' }).waitFor();
      await page.locator('summary').filter({ hasText: 'Керування' }).click();
      assert.equal(await page.getByRole('button', { name: 'Закрити рейд' }).count(), 0);
      assert.equal(await page.getByRole('button', { name: 'Видалити рейд' }).isVisible(), true);
    });
    await view('full');
    await check('a full raid announces the bench', async () => { await page.getByRole('strong').filter({ hasText: 'Основний склад заповнений' }).waitFor(); });
    await view('manager');
    await check('raid page fits nine mobile and desktop widths', async () => {
      for (const width of [320, 360, 390, 520, 760, 1024, 1280, 1600, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'overflow at ' + width);
      }
      await page.setViewportSize({ width: 390, height: 900 }); await page.screenshot({ path: file('mobile-390.png'), fullPage: true });
    });

    await client();
    await check('live status reports a new roster once and ignores other raids', async () => {
      const update = raidId => page.evaluate(id => window.dispatchEvent(new CustomEvent('dashboard:raid-updated', { detail: { raidId: id } })), raidId);
      await live().getByText('Автооновлення активне').waitFor(); assert.equal(api.snapshots, 0);
      await update('another00'); await page.waitForTimeout(50); assert.equal(api.snapshots, 0);
      await update('fixture00'); await live().getByText('3/10').waitFor(); assert.equal(await page.evaluate(() => window.toasts.length), 0);
      api.snapshot = { ...api.snapshot, revision: 'r2', roster: 4 };
      await update('fixture00'); await live().getByText('4/10').waitFor(); assert.equal(await page.evaluate(() => window.toasts.length), 1);
      const before = api.snapshots; await update('fixture00');
      await page.waitForFunction(() => document.querySelector('.raid-live-sync').textContent.includes('Оновлено'));
      assert.equal(api.snapshots, before + 1); assert.equal(await page.evaluate(() => window.toasts.length), 1);
    });
    await check('a rejected live read is shown without dropping the last roster', async () => {
      api.snapshotStatus = 404; api.snapshot = { error: 'missing' };
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('dashboard:raid-updated', { detail: { raidId: 'fixture00' } })));
      await live().getByText('Оновлення не вдалося').waitFor(); assert.equal(await live().getByText('4/10').count(), 1);
    });
    await check('global live refresh waits for an edited field and resumes afterwards', async () => {
      await page.locator('#note').focus(); await page.evaluate(() => window.dispatchEvent(new CustomEvent('dashboard:data-mutated')));
      await page.clock.fastForward(800); assert.equal(await page.evaluate(() => window.refreshes), 0);
      await page.locator('#note').blur(); await page.evaluate(() => window.dispatchEvent(new CustomEvent('dashboard:data-mutated')));
      await page.clock.fastForward(800); assert.equal(await page.evaluate(() => window.refreshes), 1);
    });

    await client(); await box().waitFor();
    await check('saved reminder opt-out is loaded and nothing is written before a change', async () => {
      assert.equal(await box().isChecked(), false); assert.equal(await save().isDisabled(), true); assert.equal(api.writes.length, 0);
    });
    await check('a page update preserves the unsaved reminder choice', async () => {
      await box().check(); await page.evaluate(() => window.show('r9')); await page.waitForTimeout(30);
      assert.equal(await box().isChecked(), true); assert.equal(api.writes.length, 0);
    });
    await check('confirmed preference is written once', async () => {
      await save().click(); await page.getByRole('status').filter({ hasText: 'Налаштування збережено' }).waitFor();
      assert.deepEqual(api.writes, [{ enabled: true }]); assert.equal(await save().isDisabled(), true);
    });
    await client(); await box().check();
    await check('two same-tick submits send only one write', async () => {
      await page.evaluate(() => { const form = document.querySelector('form'); form.requestSubmit(); form.requestSubmit(); });
      await page.getByRole('status').filter({ hasText: 'Налаштування збережено' }).waitFor(); assert.equal(api.writes.length, 1);
    });
    for (const [write, name] of [['html', 'HTTP 200 HTML never confirms the preference'], ['fail', 'server rejection returns to the stored preference']]) {
      await client({ write }); await box().check(); await save().click();
      await check(name, async () => {
        await page.getByRole('alert').filter({ hasText: 'Відповідь не підтверджено' }).waitFor();
        assert.equal(await box().isChecked(), false); assert.equal(api.writes.length, 1); assert.equal(await page.getByText('Налаштування збережено').count(), 0);
      });
    }
    await client({ write: 'hang' }); await box().check(); await save().click();
    await check('a lost response releases controls without retrying the write', async () => {
      await page.getByRole('button', { name: 'Зберігаємо…' }).waitFor(); await page.clock.fastForward(11_000);
      await page.getByRole('alert').filter({ hasText: 'Відповідь не підтверджено' }).waitFor();
      assert.equal(await box().isEnabled(), true); assert.equal(api.writes.length, 1);
    });
    await client({ read: 'hang' });
    await check('preference request has a deadline and a retry', async () => {
      await page.waitForFunction(() => document.body.innerText.includes('Завантажуємо налаштування'));
      // The read may retry once; both attempts must end inside the total deadline.
      for (let i = 0; i < 3; i++) { await page.clock.fastForward(10_500); await page.waitForTimeout(30); }
      await page.getByRole('alert').filter({ hasText: 'Не вдалося завантажити' }).waitFor(); assert.equal(await box().count(), 0);
      api.read = 'ok'; await page.getByRole('button', { name: 'Оновити стан' }).click(); await box().waitFor();
      assert.equal(await box().isChecked(), false); assert.equal(api.writes.length, 0);
    });
    await check('no browser runtime errors', async () => assert.deepEqual(errors, []));
    console.log(`[check-raid-attendance-browser] ${passed}/${passed} passed`);
    fs.writeFileSync(file('results.json'), JSON.stringify({ passed, failed: 0, scenarios, browser: await browser.version(), errors }, null, 2));
  } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
