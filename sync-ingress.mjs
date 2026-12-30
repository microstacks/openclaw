import { readFile, writeFile } from 'node:fs/promises';

const path = new URL('./.stack', import.meta.url);
const router = JSON.parse(await readFile(path, 'utf8'));
router.args = ['/etc/microstacks/assistant-router/start-router.sh'];
router.configs = ['Caddyfile', 'start-router.sh'].map(name => ({
  source: './ingress/' + name,
  target: '/etc/microstacks/assistant-router/' + name,
}));
router.env = router.env.filter(({ key }) => key !== 'ASSISTANT_CADDYFILE');
delete router.volumes;
await writeFile(path, JSON.stringify(router, null, 2) + '\n');
