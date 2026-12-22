'use strict';
const { Plugin, PluginSettingTab, Setting, Notice } = require('obsidian');
const { ViewPlugin, Decoration, EditorView } = require('@codemirror/view');
const { RangeSetBuilder, Prec } = require('@codemirror/state');

const DEFAULTS = { mode: 'auto', detect: 'first', font: '' };
const MODES = { auto: 'خودکار', rtl: 'راست‌چین', ltr: 'چپ‌چین' };
const RTL = /[\u0591-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;

// بخش‌هایی که نباید در تشخیص جهت اثر بگذارند
function clean(text) {
  return text
    .replace(/`[^`]*`/g, ' ')
    .replace(/\$[^$]*\$/g, ' ')
    .replace(/\[!\w+\][+-]?/g, ' ')
    .replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/\]\([^)]*\)/g, ']')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^[\s>]*(?:[-*+]|\d+[.)])?\s*\[.\]/, ' ');
}

function detect(text, method) {
  const letters = clean(text).match(/\p{L}/gu);
  if (!letters) return null;
  if (method === 'majority') {
    const rtl = letters.filter(c => RTL.test(c)).length;
    return rtl * 2 >= letters.length ? 'rtl' : 'ltr';
  }
  return RTL.test(letters[0]) ? 'rtl' : 'ltr';
}

// جهت همه‌ی خط‌های سند؛ کد، فرمول و frontmatter همیشه چپ‌چین
function lineDirections(doc, settings) {
  const dirs = [];
  let fence = null, math = false, front = false, forced = null, prev = null, n = 0;
  for (const line of doc.iterLines()) {
    n++;
    const t = line.replace(/^[\s>]+/, '');
    if (n === 1 && line === '---') { front = true; dirs.push('ltr'); continue; }
    if (front) {
      const m = line.match(/^direction:\s*["']?(rtl|ltr|auto)/i);
      if (m) forced = m[1].toLowerCase();
      if (line === '---') front = false;
      dirs.push('ltr'); continue;
    }
    const f = t.match(/^(`{3,}|~{3,})/);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      dirs.push('ltr'); continue;
    }
    if (f) { fence = f[1]; dirs.push('ltr'); continue; }
    if (t.startsWith('$$')) {
      if (!(t.length > 2 && t.trimEnd().endsWith('$$'))) math = !math;
      dirs.push('ltr'); continue;
    }
    if (math) { dirs.push('ltr'); continue; }
    const mode = forced || settings.mode;
    const dir = mode === 'auto' ? (detect(line, settings.detect) || prev) : mode;
    prev = dir;
    dirs.push(dir);
  }
  return dirs;
}

function editorExtension(plugin) {
  const view = ViewPlugin.fromClass(class {
    constructor(v) { this.dirs = lineDirections(v.state.doc, plugin.settings); this.decorations = this.build(v); }
    update(u) {
      if (u.docChanged) this.dirs = lineDirections(u.state.doc, plugin.settings);
      if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view);
    }
    build(v) {
      const b = new RangeSetBuilder();
      for (const { from, to } of v.visibleRanges) {
        for (let pos = from; pos <= to;) {
          const line = v.state.doc.lineAt(pos);
          const dir = this.dirs[line.number - 1] || 'auto';
          b.add(line.from, line.from, Decoration.line({ attributes: { dir } }));
          pos = line.to + 1;
        }
      }
      return b.finish();
    }
  }, { decorations: p => p.decorations });
  return [EditorView.perLineTextDirection.of(true), Prec.highest(view)];
}

module.exports = class PersianRtlPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULTS, await this.loadData());
    this.extensions = [editorExtension(this)];
    this.registerEditorExtension(this.extensions);
    this.registerMarkdownPostProcessor((el, ctx) => this.processReading(el, ctx));
    this.addSettingTab(new SettingsTab(this.app, this));
    this.addRibbonIcon('pilcrow-right', 'تغییر جهت متن', () => this.cycle());
    this.addCommand({ id: 'cycle', name: 'تغییر جهت (خودکار / راست / چپ)', callback: () => this.cycle() });
    for (const [mode, label] of Object.entries(MODES)) {
      this.addCommand({ id: mode, name: label, callback: () => this.setMode(mode) });
    }
    this.applyFont();
    this.app.workspace.onLayoutReady(() => this.refresh());
  }

  onunload() {
    document.body.classList.remove('persian-rtl-font');
    document.body.style.removeProperty('--persian-rtl-font');
  }

  processReading(el, ctx) {
    const forced = String(ctx.frontmatter?.direction || '').toLowerCase();
    const mode = MODES[forced] ? forced : this.settings.mode;
    const dirOf = node => {
      if (mode !== 'auto') return mode;
      const copy = node.cloneNode(true);
      copy.querySelectorAll('pre, code, .math, .frontmatter').forEach(x => x.remove());
      return detect(copy.textContent, this.settings.detect) || 'auto';
    };
    el.querySelectorAll('p, h1, h2, h3, h4, h5, h6, ul, ol, li, blockquote, table, th, td, .callout')
      .forEach(node => node.setAttribute('dir', dirOf(node)));
    el.querySelectorAll('pre, code, .math').forEach(node => node.setAttribute('dir', 'ltr'));
  }

  async cycle() {
    const keys = Object.keys(MODES);
    await this.setMode(keys[(keys.indexOf(this.settings.mode) + 1) % keys.length]);
  }

  async setMode(mode) {
    this.settings.mode = mode;
    await this.save();
    new Notice('جهت متن: ' + MODES[mode]);
  }

  async save() {
    await this.saveData(this.settings);
    this.applyFont();
    this.refresh();
  }

  applyFont() {
    const font = this.settings.font.trim();
    document.body.classList.toggle('persian-rtl-font', !!font);
    document.body.style.setProperty('--persian-rtl-font', JSON.stringify(font));
  }

  refresh() {
    this.extensions.length = 0;
    this.extensions.push(editorExtension(this));
    this.app.workspace.updateOptions();
    this.app.workspace.getLeavesOfType('markdown').forEach(l => l.view.previewMode?.rerender(true));
  }
};

class SettingsTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const { containerEl: el, plugin } = this;
    el.empty();
    const set = async (key, value) => { plugin.settings[key] = value; await plugin.save(); };
    new Setting(el).setName('جهت متن')
      .addDropdown(d => d.addOptions(MODES).setValue(plugin.settings.mode).onChange(v => set('mode', v)));
    new Setting(el).setName('روش تشخیص خودکار')
      .addDropdown(d => d.addOptions({ first: 'اولین حرف خط', majority: 'اکثریت حروف خط' })
        .setValue(plugin.settings.detect).onChange(v => set('detect', v)));
    new Setting(el).setName('فونت').setDesc('نام فونت نصب‌شده روی دستگاه، مثلاً Vazirmatn')
      .addText(t => t.setValue(plugin.settings.font).onChange(v => set('font', v)));
  }
}
