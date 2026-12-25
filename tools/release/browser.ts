/** Una ventana aparte de un Chrome ya abierto con `--remote-debugging-port`, por su protocolo de depuración. */
import { readFile } from 'node:fs/promises';
import { transformWithOxc } from 'vite';

type Answer = Record<string, never>;
type Send = (method: string, params?: object) => Promise<Answer>;

/** Los dos perfiles del juego, con la pantalla de cada uno. */
export const PROFILES = {
  mobile: { title: 'teléfono', width: 402, height: 874, scale: 2 },
  desktop: { title: 'computadora', width: 1280, height: 720, scale: 1 },
} as const;
export type Profile = keyof typeof PROFILES;

export interface Tab {
  send: Send;
  /** Lo que da una expresión en la página; espera si es una promesa. */
  ask: <T>(expression: string) => Promise<T>;
  /** Los errores que la página escribió en su consola. */
  errors: string[];
  close: () => Promise<void>;
}

interface Message {
  id?: number;
  method?: string;
  params?: { type?: string; args?: { value?: unknown; description?: string }[]; exceptionDetails?: { text: string; exception?: { description?: string } } };
  result: Answer;
  error?: { message: string };
}

async function connect(address: string, hear: (message: Message) => void = () => {}): Promise<{ send: Send; close: () => void }> {
  const socket = new WebSocket(address);
  await new Promise((ok, fail) => {
    socket.onopen = ok;
    socket.onerror = () => fail(new Error(`Chrome no contesta en ${address}`));
  });
  const waiting = new Map<number, { ok: (value: Answer) => void; fail: (why: Error) => void }>();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data)) as Message;
    const asked = message.id === undefined ? undefined : waiting.get(message.id);
    if (!asked) return hear(message);
    waiting.delete(message.id!);
    if (message.error) asked.fail(new Error(message.error.message));
    else asked.ok(message.result);
  };
  socket.onclose = () => {
    for (const { fail } of waiting.values()) fail(new Error('Se cerró la página'));
  };
  let last = 0;
  return {
    send: (method, params = {}) =>
      new Promise((ok, fail) => {
        waiting.set(++last, { ok, fail });
        socket.send(JSON.stringify({ id: last, method, params }));
      }),
    close: () => socket.close(),
  };
}

function problemOf({ method, params }: Message): string | null {
  const thrown = params?.exceptionDetails;
  if (method === 'Runtime.exceptionThrown' && thrown) return thrown.exception?.description ?? thrown.text;
  if (method === 'Runtime.consoleAPICalled' && params?.type === 'error') return (params.args ?? []).map((a) => String(a.value ?? a.description)).join(' ');
  return null;
}

/** Abre una ventana vacía, con su propia caché y sus propios datos guardados. */
export async function openTab(port: string, profile: Profile): Promise<Tab> {
  const root = `localhost:${port}`;
  const version = await fetch(`http://${root}/json/version`).catch(() => {
    throw new Error(`No hay un Chrome en el puerto ${port}: ábrelo con --remote-debugging-port=${port}`);
  });
  const chrome = await connect(((await version.json()) as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl);
  const { browserContextId } = await chrome.send('Target.createBrowserContext', { disposeOnDetach: true });
  // En ventana propia: una pestaña tapada por otra casi no dibuja.
  const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank', browserContextId, newWindow: true });
  const errors: string[] = [];
  const page = await connect(`ws://${root}/devtools/page/${String(targetId)}`, (message) => {
    const problem = problemOf(message);
    if (problem) errors.push(problem.slice(0, 400));
  });
  const { width, height, scale } = PROFILES[profile];
  const phone = profile === 'mobile';
  for (const domain of ['Page', 'Runtime']) await page.send(`${domain}.enable`);
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: phone });
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: phone });
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  return {
    send: page.send,
    errors,
    ask: async <T>(expression: string): Promise<T> => {
      const { result, exceptionDetails } = (await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })) as unknown as {
        result: { value: T };
        exceptionDetails?: { text: string; exception?: { description?: string } };
      };
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    },
    close: async () => {
      page.close();
      await chrome.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
      chrome.close();
    },
  };
}

/** Pone un archivo de TypeScript sin imports a correr en la página antes que el juego. */
export async function runBefore(tab: Tab, file: URL): Promise<void> {
  const { code } = await transformWithOxc(await readFile(file, 'utf8'), file.pathname);
  const source = `(() => {${code.replace(/^export \{\s*\};$/m, '')}})()`;
  await tab.send('Page.addScriptToEvaluateOnNewDocument', { source });
}

export async function go(tab: Tab, url: string): Promise<void> {
  const { errorText } = await tab.send('Page.navigate', { url });
  if (errorText) throw new Error(`Chrome no pudo abrir ${url}: ${String(errorText)}`);
}

export const wait = (seconds: number): Promise<void> => new Promise((ok) => setTimeout(ok, seconds * 1000));

/** Espera a que `expression` dé algo verdadero; se queja con `what` si pasan `seconds`. */
export async function until(tab: Tab, expression: string, what: string, seconds: number): Promise<void> {
  const end = Date.now() + seconds * 1000;
  while (!(await tab.ask<unknown>(`!!(${expression})`))) {
    if (Date.now() > end) throw new Error(`${what}: no pasó en ${seconds} s. ${tab.errors.slice(0, 3).join(' | ')}${await tab.ask<string>("`${location.href} · ${document.getElementById('loading-label')?.textContent ?? document.title}`")}`);
    await wait(0.2);
  }
}
