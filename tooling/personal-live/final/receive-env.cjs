// Reuses the retained send-env.ps1 memory-only handoff. No credentials are persisted.
(async () => {
  const net = await import('node:net');
  const { spawn } = await import('node:child_process');
  const { createInterface } = await import('node:readline');
  const keys = ['API_LIVE_EMAIL', 'API_LIVE_PASSWORD', 'API_LIVE_SECOND_EMAIL', 'API_LIVE_SECOND_PASSWORD'];
  let ready = false;
  let browser;
  const server = net.createServer(socket => {
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      data += chunk;
      if (!data.includes('\n')) return;
      try {
        const values = JSON.parse(data.split('\n')[0]);
        if (values.action === 'close') { socket.end('Closed\n'); browser?.stdin.end('close\n'); server.close(); input.close(); return; }
        if (!keys.every(key => typeof values[key] === 'string' && values[key].trim())) throw Error();
        for (const key of keys) process.env[key] = values[key];
        ready = true;
        socket.end('QA environment received in memory.\n');
        console.log('QA_ENV_READY (values withheld)');
      } catch { socket.end('Invalid handoff; values withheld.\n'); }
      data = '';
    });
  });
  server.listen('\\\\.\\pipe\\planexa-personal-final-qa-env', () => console.log(`QA_ENV_HANDOFF_WAITING pid=${process.pid}`));
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on('line', line => {
    if (line.startsWith('env ')) {
      try {
        const values = JSON.parse(line.slice(4));
        if (!keys.every(key => typeof values[key] === 'string' && values[key].trim())) throw Error();
        for (const key of keys) process.env[key] = values[key];
        ready = true; console.log('QA_ENV_READY (values withheld)');
      } catch { console.log('Invalid handoff; values withheld.'); }
      return;
    }
    if (line === 'close') { browser?.stdin.end('close\n'); server.close(); input.close(); return; }
    if (/^run(?: (?:core|targeted|reads|completion|sessions))?$/.test(line) && ready) {
      const child = spawn(process.execPath, ['tooling/personal-live/final/run.mjs'], { env: { ...process.env, PERSONAL_FINAL_PHASE: line.split(' ')[1] ?? 'authentication' }, stdio: ['ignore', 'inherit', 'inherit'] });
      child.on('exit', code => console.log(`RUN_EXIT ${code}`));
    } else if (line === 'browser' && ready) {
      browser = spawn(process.execPath, ['tooling/personal-live/final/browser.cjs'], { env: process.env, stdio: ['pipe', 'inherit', 'inherit'] });
    } else if (line.startsWith('browser ') && browser) browser.stdin.write(line.slice(8) + '\n');
    else console.log(ready ? 'Use run, browser or close' : 'QA_ENV_HANDOFF_WAITING');
  });
})();
