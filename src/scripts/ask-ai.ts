/**
 * "Ask an AI" prompt builder.
 *
 * Any element with `data-ask` gets a button that opens a small panel. The panel builds a
 * prompt from the page itself and lets the student copy it or open an LLM chat in a new tab.
 * Nothing is sent anywhere by this script.
 *
 * - data-ask="page":   the whole lesson (text, code blocks, exercises and quizzes without answers).
 * - data-ask="runner": the exercise statement, the student's current code, inputs and last output.
 * - data-ask="quiz":   the question, its code and options, and the option the student picked.
 */

const LLMS = [
  { label: 'ChatGPT', url: 'https://chatgpt.com/', q: 'https://chatgpt.com/?q=' },
  { label: 'Claude', url: 'https://claude.ai/new', q: 'https://claude.ai/new?q=' },
  { label: 'Gemini', url: 'https://gemini.google.com/app', q: null },
];
// Long prompts do not fit in a URL: the chat opens empty and the prompt stays on the clipboard.
const MAX_URL_PROMPT = 6000;

const RUNNER_PLACEHOLDERS = ['La salida de tu código aparecerá aquí...', 'Código reiniciado.'];

type Kind = 'page' | 'runner' | 'quiz';

/* ---------- DOM to Markdown ---------- */

function fence(code: string): string {
  return '```python\n' + code.replace(/\s+$/, '') + '\n```';
}

/** Code of a Starlight (Expressive Code) block: one `.ec-line` per line. */
function codeOf(block: Element): string {
  const lines = block.querySelectorAll('.ec-line');
  if (lines.length) return [...lines].map((l) => l.textContent ?? '').join('\n');
  return block.querySelector('pre')?.textContent ?? block.textContent ?? '';
}

function inline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (!(node instanceof Element)) return '';
  if (node.matches('.sl-anchor-link, .sr-only, button, script, style')) return '';
  const inner = [...node.childNodes].map(inline).join('');
  if (node.tagName === 'CODE') return '`' + inner + '`';
  if (node.tagName === 'STRONG' || node.tagName === 'B') return '**' + inner + '**';
  if (node.tagName === 'BR') return '\n';
  return inner;
}

function tidy(text: string): string {
  return text.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
}

function quizMarkdown(quiz: Element, withPick: boolean): string {
  const out: string[] = [];
  const question = quiz.querySelector('.quiz-question');
  if (question) out.push(tidy(inline(question)));
  const code = quiz.querySelector('.expressive-code');
  if (code) out.push(fence(codeOf(code)));
  quiz.querySelectorAll('.quiz-option').forEach((opt) => {
    const letter = opt.querySelector('.quiz-letter')?.textContent ?? '';
    const text = opt.querySelector('.quiz-text')?.textContent ?? '';
    const t = text.trim();
    out.push(t.includes('\n') ? `${letter})\n\`\`\`\n${t}\n\`\`\`` : `${letter}) ${t}`);
  });
  if (withPick) {
    const picked = quiz.querySelector<HTMLElement>('.quiz-option.is-selected');
    if (picked) {
      const letter = picked.querySelector('.quiz-letter')?.textContent ?? '';
      const ok = picked.dataset.correct === 'true';
      const why = quiz.querySelector(`.quiz-explanation[data-index="${picked.dataset.index}"]`);
      out.push(
        `Elegí la ${letter}. La guía dice que ${ok ? 'es correcta' : 'no es correcta'}` +
          (why ? `: ${tidy(inline(why)).replace(/^\*\*[^*]*\*\*\s*/, '')}` : '.'),
      );
    }
  }
  return out.join('\n');
}

function block(el: Element): string {
  if (el.matches('.ask-ai, script, style, .sl-anchor-link')) return '';
  if (el.matches('.sl-heading-wrapper')) {
    const h = el.querySelector('h1, h2, h3, h4, h5, h6');
    return h ? block(h) : '';
  }
  const heading = /^H([1-6])$/.exec(el.tagName);
  if (heading) return '#'.repeat(Number(heading[1])) + ' ' + tidy(inline(el));
  if (el.matches('.expressive-code')) return fence(codeOf(el));
  if (el.matches('.py-playground')) {
    const code = (el as HTMLElement).dataset.initial ?? '';
    return 'Ejercicio interactivo. Código inicial:\n' + fence(code);
  }
  if (el.matches('.quiz')) return 'Pregunta de práctica:\n' + quizMarkdown(el, false);
  if (el.matches('.py-tutor')) {
    const code = (el as HTMLElement).dataset.code;
    return code ? 'Visualización paso a paso (Python Tutor) de este código:\n' + fence(code) : '';
  }
  if (el.tagName === 'P') return tidy(inline(el));
  if (el.tagName === 'UL' || el.tagName === 'OL') {
    return [...el.children]
      .map((li, i) => (el.tagName === 'OL' ? `${i + 1}. ` : '- ') + childrenMarkdown(li).replace(/\n/g, '\n  '))
      .join('\n');
  }
  if (el.tagName === 'TABLE') {
    return [...el.querySelectorAll('tr')]
      .map((tr) => '| ' + [...tr.children].map((c) => tidy(inline(c))).join(' | ') + ' |')
      .join('\n');
  }
  if (el.tagName === 'PRE') return fence(el.textContent ?? '');
  return childrenMarkdown(el);
}

function childrenMarkdown(el: Element): string {
  const hasBlocks = [...el.children].some((c) =>
    c.matches('p, ul, ol, pre, table, div, aside, section, figure, h1, h2, h3, h4, h5, h6, details'),
  );
  if (!hasBlocks) return tidy(inline(el));
  return [...el.childNodes]
    .map((n) => (n instanceof Element ? block(n) : tidy(n.textContent ?? '')))
    .filter(Boolean)
    .join('\n\n');
}

/* ---------- Context ---------- */

function content(): Element | null {
  return document.querySelector('.sl-markdown-content');
}

function lessonTitle(): string {
  return document.querySelector('h1#_top')?.textContent?.trim() || document.title;
}

/** Top-level block of the lesson that holds `el`. */
function topBlock(el: Element): Element {
  const root = content();
  let node = el;
  while (root && node.parentElement && node.parentElement !== root) node = node.parentElement;
  return node;
}

const isHeading = (el: Element) => el.matches('.sl-heading-wrapper, h1, h2, h3, h4, h5, h6');

/** The heading and paragraphs right before an exercise, up to its heading. */
function statementBefore(el: Element): string {
  const parts: string[] = [];
  let prev = topBlock(el).previousElementSibling;
  while (prev) {
    if (prev.matches('.py-playground, .quiz')) break;
    const md = block(prev);
    if (md) parts.unshift(md);
    if (isHeading(prev)) break;
    prev = prev.previousElementSibling;
  }
  return parts.join('\n\n');
}

function intro(): string {
  return `Estoy aprendiendo Python desde cero con una guía de estudio. Lección: "${lessonTitle()}".`;
}

function tutorRules(extra: string): string {
  return (
    'Actúa como tutor de programación para principiantes. ' +
    extra +
    ' Usa solo lo que se ve en la guía hasta esta lección y explica en español simple. ' +
    'Termina con una pregunta corta para comprobar que entendí.'
  );
}

function pagePrompt(doubt: string): string {
  const root = content();
  const body = root ? childrenMarkdown(root) : '';
  return [
    intro(),
    '',
    '## Contenido de la lección',
    body,
    '',
    '## Mi duda',
    doubt || 'Explícame la idea principal de esta lección con un ejemplo distinto al de la guía.',
    '',
    tutorRules(
      'Explícame los conceptos con ejemplos cortos. Si te pregunto por un ejercicio, dame pistas de a una y no me des el código resuelto salvo que te lo pida.',
    ),
  ].join('\n');
}

function runnerPrompt(box: HTMLElement, doubt: string): string {
  const editor = box.querySelector<HTMLTextAreaElement>('.py-editor');
  const inputs = box.querySelector<HTMLTextAreaElement>('.py-inputs')?.value.trim() ?? '';
  const output = box.querySelector('.py-output')?.textContent?.trim() ?? '';
  const hint = box.querySelector('.py-hint p')?.textContent?.trim() ?? '';
  const solved = box.querySelector('.py-status.solved') !== null;
  const initial = box.dataset.initial ?? '';
  const code = editor?.value ?? '';
  const ran = output !== '' && !RUNNER_PLACEHOLDERS.includes(output);

  const lines = [intro(), '', '## Enunciado del ejercicio', statementBefore(box) || '(sin enunciado)'];
  if (initial.trim() && initial.trim() !== code.trim()) lines.push('', '## Código que entrega la guía', fence(initial));
  lines.push('', '## Mi código', code.trim() ? fence(code) : '(todavía no escribo nada)');
  if (inputs) lines.push('', '## Entradas que usé (una por línea)', '```\n' + inputs + '\n```');
  lines.push('', '## Lo que pasó al ejecutarlo', ran ? '```\n' + output + '\n```' : '(todavía no lo ejecuto)');
  if (solved) lines.push('', 'El ejercicio ya está marcado como superado.');
  if (hint) lines.push('', '## Pista de la guía', hint);
  lines.push(
    '',
    '## Mi duda',
    doubt || (ran ? 'No entiendo por qué mi código no hace lo que pide el ejercicio.' : 'No sé cómo empezar este ejercicio.'),
    '',
    tutorRules(
      'Ayúdame a encontrar el error o el siguiente paso yo mismo: dame una pista a la vez, empezando por la más general, y no me escribas el código corregido completo salvo que te lo pida. Si hay un error de Python, explícame qué significa el mensaje.',
    ),
  );
  return lines.join('\n');
}

function quizPrompt(quiz: HTMLElement, doubt: string): string {
  const answered = quiz.querySelector('.quiz-option.is-selected') !== null;
  return [
    intro(),
    '',
    '## Pregunta de práctica',
    quizMarkdown(quiz, true),
    '',
    '## Mi duda',
    doubt || (answered ? 'Explícame por qué el código imprime eso.' : 'No sé cuál es la respuesta.'),
    '',
    tutorRules(
      answered
        ? 'Recorre el código línea por línea mostrando cómo cambian las variables y el resultado de cada condición.'
        : 'No me digas la respuesta todavía: ayúdame a razonarla siguiendo el código línea por línea.',
    ),
  ].join('\n');
}

/* ---------- Clipboard ---------- */

function legacyCopy(text: string): Promise<void> {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  return ok ? Promise.resolve() : Promise.reject(new Error('copy failed'));
}

function copyText(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(text).catch(() => legacyCopy(text));
  }
  return legacyCopy(text);
}

/* ---------- UI ---------- */

const LABELS: Record<Kind, string> = {
  page: 'Preguntar a una IA sobre esta lección',
  runner: 'Preguntar a una IA sobre este ejercicio',
  quiz: 'Preguntar a una IA sobre esta pregunta',
};

let panelCount = 0;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

function mount(host: HTMLElement): void {
  const kind = host.dataset.ask as Kind;
  if (!(kind in LABELS)) return;
  const build = (doubt: string): string => {
    if (kind === 'runner') return runnerPrompt(host.closest<HTMLElement>('.py-playground')!, doubt);
    if (kind === 'quiz') return quizPrompt(host.closest<HTMLElement>('.quiz')!, doubt);
    return pagePrompt(doubt);
  };

  const id = `ask-ai-panel-${++panelCount}`;
  const toggle = el('button', 'ask-ai-toggle', '🤖 ' + LABELS[kind]);
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', id);

  const panel = el('div', 'ask-ai-panel');
  panel.id = id;
  panel.hidden = true;

  const noteLabel = el('label', 'ask-ai-note');
  noteLabel.append(el('span', undefined, 'Tu duda (opcional):'));
  const note = el('textarea');
  note.rows = 2;
  note.placeholder = 'Ej.: no entiendo por qué el ciclo no se detiene';
  noteLabel.append(note);

  const actions = el('div', 'ask-ai-actions');
  const status = el('p', 'ask-ai-status');
  status.setAttribute('aria-live', 'polite');
  const say = (msg: string) => (status.textContent = msg);

  const copyBtn = el('button', 'ask-ai-btn ask-ai-primary', 'Copiar prompt');
  copyBtn.type = 'button';
  copyBtn.addEventListener('click', () => {
    copyText(build(note.value.trim())).then(
      () => say('Prompt copiado. Pégalo en el chat de la IA que uses.'),
      () => say('No se pudo copiar. Ábrelo en "Ver prompt" y cópialo a mano.'),
    );
  });
  actions.append(copyBtn);

  for (const m of LLMS) {
    const b = el('button', 'ask-ai-btn', 'Abrir ' + m.label);
    b.type = 'button';
    b.addEventListener('click', () => {
      const text = build(note.value.trim());
      const viaUrl = m.q !== null && text.length <= MAX_URL_PROMPT;
      // Copy before opening the tab: clipboard writes need this document to keep focus.
      const copied = copyText(text);
      window.open(viaUrl ? m.q + encodeURIComponent(text) : m.url, '_blank', 'noopener');
      copied.then(
        () => say(viaUrl ? `Abrí ${m.label} con el prompt (también quedó copiado).` : `Prompt copiado. Pégalo en ${m.label}.`),
        () => say(`Abrí ${m.label}. Copia el prompt desde "Ver prompt".`),
      );
    });
    actions.append(b);
  }

  const details = el('details', 'ask-ai-preview');
  details.append(el('summary', undefined, 'Ver prompt'));
  const pre = el('pre');
  details.append(pre);
  const refresh = () => {
    if (details.open) pre.textContent = build(note.value.trim());
  };
  details.addEventListener('toggle', refresh);
  note.addEventListener('input', refresh);

  panel.append(noteLabel, actions, details, status);

  toggle.addEventListener('click', () => {
    const open = panel.hidden;
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) {
      say('');
      refresh();
    }
  });

  host.append(toggle, panel);
}

document.querySelectorAll<HTMLElement>('[data-ask]').forEach((host) => {
  if (!host.dataset.askMounted) {
    host.dataset.askMounted = 'true';
    mount(host);
  }
});
