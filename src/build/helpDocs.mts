import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { decodeHTMLStrict } from 'entities';
import { Marked, type Token, type Tokens } from 'marked';
import type { Plugin } from 'vite';
import { compareVersionNumbers } from '../contracts/version.mjs';

const repository = 'https://gitlab.com/wihel_de/slack-status-bot-custom';
const guideSections = ['configuration', 'usage', 'troubleshooting'];
const versionPattern = /^v?(\d+(?:\.\d+){2,3}(?:-[0-9a-z]+(?:[.-][0-9a-z]+)*)?)(?:\+[0-9a-z.-]+)?$/i;
const imageTypes = new Map([
  ['.avif', 'image/avif'], ['.gif', 'image/gif'], ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'], ['.png', 'image/png'], ['.svg', 'image/svg+xml'], ['.webp', 'image/webp'],
]);

type HelpView = 'guide' | 'releases';
type HelpSource = 'README.md' | 'CHANGELOG.md';

interface HelpRelease {
  version: string;
  id: string;
  title: string;
  html: string;
}

export interface HelpDocs {
  guideHtml: string;
  releases: HelpRelease[];
}

interface HelpDocument {
  source: HelpSource;
  view: HelpView;
  tokens: Token[];
  headingIds: Map<Tokens.Heading, string>;
  includedIds: Set<string>;
  firstAnchor?: string;
}

interface ReleaseStart {
  index: number;
  token: Tokens.Heading;
  title: string;
  version: string | null;
}

function isHeading(token: Token): token is Tokens.Heading {
  return token.type === 'heading';
}

function inlineText(tokens: Token[]): string {
  return tokens.map(token => {
    if (token.type === 'html') return '';
    if ('tokens' in token && Array.isArray(token.tokens)) return inlineText(token.tokens);
    if (!('text' in token) || typeof token.text !== 'string') return '';
    return token.type === 'text' ? decodeHTMLStrict(token.text) : token.text;
  }).join('');
}

function indexHeadings(source: HelpSource, view: HelpView, markdown: string): HelpDocument {
  const tokens = new Marked().lexer(markdown);
  const headingIds = new Map<Tokens.Heading, string>();
  const used = new Set<string>();
  new Marked().walkTokens(tokens, token => {
    if (!isHeading(token)) return;
    const slug = inlineText(token.tokens).toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/g, '-') || 'section';
    let unique = slug;
    for (let suffix = 1; used.has(unique); suffix++) unique = `${slug}-${suffix}`;
    used.add(unique);
    headingIds.set(token, unique);
  });
  return { source, view, tokens, headingIds, includedIds: new Set<string>() };
}

function markIncludedHeadings(document: HelpDocument, tokens: Token[]) {
  new Marked().walkTokens(tokens, token => {
    if (isHeading(token)) document.includedIds.add(document.headingIds.get(token)!);
  });
}

function selectGuideSections(document: HelpDocument) {
  const starts = document.tokens.flatMap((token, index) => isHeading(token) && token.depth === 2 ? [index] : []);
  return guideSections.flatMap(id => {
    const start = starts.findIndex(index => document.headingIds.get(document.tokens[index] as Tokens.Heading) === id);
    if (start === -1) throw new Error(`${document.source}: missing required Help section #${id}`);
    return document.tokens.slice(starts[start], starts[start + 1]);
  });
}

function compareVersions(left: string, right: string): number {
  const [leftCore, ...leftSuffix] = left.split('-');
  const [rightCore, ...rightSuffix] = right.split('-');
  const difference = compareVersionNumbers(leftCore, rightCore);
  if (difference) return difference;
  if (!leftSuffix.length || !rightSuffix.length) return Number(!leftSuffix.length) - Number(!rightSuffix.length);

  const leftPreview = leftSuffix.join('-').split('.');
  const rightPreview = rightSuffix.join('-').split('.');
  for (let index = 0; index < Math.min(leftPreview.length, rightPreview.length); index++) {
    const a = leftPreview[index];
    const b = rightPreview[index];
    if (a === b) continue;
    const aNumeric = /^\d+$/.test(a);
    const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) return Number(a) - Number(b);
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
    return a < b ? -1 : 1;
  }
  return leftPreview.length - rightPreview.length;
}

function selectReleaseSections(document: HelpDocument, version: string) {
  const installed = versionPattern.exec(version)?.[1];
  if (!installed) throw new Error(`package.json: invalid Help release version ${version}`);

  const starts = document.tokens.flatMap<ReleaseStart>((token, index) => {
    if (!isHeading(token) || token.depth !== 2) return [];
    const title = inlineText(token.tokens).trim();
    const label = /^(?:\[([^\]]+)\]|(\S+))(?:\s+-.*)?$/.exec(title);
    if (!label) return [];
    const versionLabel = label[1] ?? label[2];
    // Unversioned drafts do not belong to an installed release.
    if (/^unreleased$/i.test(versionLabel)) return [{ index, token, title, version: null }];
    const parsed = versionPattern.exec(versionLabel)?.[1];
    return parsed ? [{ index, token, title, version: parsed }] : [];
  });

  const releases = starts.flatMap((start, index) => {
    if (!start.version || compareVersions(start.version, installed) > 0) return [];
    const tokens = document.tokens.slice(start.index + 1, starts[index + 1]?.index);
    const id = document.headingIds.get(start.token)!;
    document.includedIds.add(id);
    markIncludedHeadings(document, tokens);
    return [{ version: start.version, title: start.title, id, tokens }];
  });
  const installedRelease = releases.find(release => release.version === installed);
  if (!installedRelease) {
    throw new Error(`${document.source}: missing installed release ${version}`);
  }
  document.firstAnchor = installedRelease.id;
  return releases.sort((a, b) => {
    if (a.version === installed || b.version === installed) return Number(b.version === installed) - Number(a.version === installed);
    return compareVersions(b.version, a.version);
  });
}

function escapeHtml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function outsideRoot(root: string, target: string) {
  const path = relative(root, target);
  return path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path);
}

/** Resolve repository-relative destinations against the checked-out tree before using them. */
function localTarget(root: string, source: HelpSource, target: string) {
  try {
    const url = new URL(target, `https://docs.invalid/${source}`);
    const rawPath = target.split(/[?#]/, 1)[0].trim();
    const path = decodeURIComponent(rawPath) || source;
    const candidate = resolve(root, path.startsWith('/') ? `.${path}` : path);
    if (outsideRoot(root, candidate)) throw new Error('outside repository');
    const resolved = realpathSync(candidate);
    if (outsideRoot(root, resolved)) throw new Error('outside repository');
    return { resolved, url };
  } catch {
    throw new Error(`${source}: unresolved local target ${target}`);
  }
}

/** GitLab opens the committed tree, so working-tree existence alone is insufficient. */
function verifyRepositoryTarget(
  root: string, revision: string, path: string, kind: 'tree' | 'blob', anchor: string,
  source: HelpSource, href: string, destination?: HelpDocument,
) {
  const object = `${revision}:${path.split(sep).join('/')}`;
  const git = (args: string[]) => execFileSync('git', args, {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    if (git(['cat-file', '-t', object]).trim() !== kind) throw new Error('unexpected Git object type');
    if (anchor && destination) {
      const committed = indexHeadings(destination.source, destination.view, git(['cat-file', 'blob', object]));
      if (![...committed.headingIds.values()].includes(anchor)) throw new Error('missing committed heading');
    }
  } catch {
    throw new Error(`${source}: unresolved repository link ${href} at ${revision.slice(0, 12)}. Commit the link target or update the link.`);
  }
}

function renderDocument(
  root: string, revision: string, document: HelpDocument, tokens: Token[],
  documents: Map<HelpSource, HelpDocument>, watchFile: (path: string) => void, release = false,
) {
  const markdown = new Marked();
  markdown.use({
    renderer: {
      html: ({ text }) => escapeHtml(text),
      heading(token) {
        const id = document.headingIds.get(token)!;
        // The app renders release entries as level 2 headings.
        const level = release ? Math.max(3, token.depth) : Math.max(2, token.depth);
        return `<h${level} id="${escapeHtml(id)}">${this.parser.parseInline(token.tokens)}</h${level}>\n`;
      },
      link({ href, title, tokens }) {
        const text = this.parser.parseInline(tokens);
        const titleAttribute = title ? ` title="${escapeHtml(title)}"` : '';
        const outbound = (url: string) => `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer"${titleAttribute}>${text}</a>`;
        if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) {
          const url = new URL(href, 'https://docs.invalid');
          return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? outbound(url.href) : text;
        }

        const { resolved, url } = localTarget(root, document.source, href);
        const path = relative(root, resolved);
        const destination = documents.get(path as HelpSource);
        let anchor = '';
        if (destination) {
          try { anchor = decodeURIComponent(url.hash.slice(1)); }
          catch { throw new Error(`${document.source}: invalid in-app anchor ${href}`); }
          const id = anchor || destination.firstAnchor;
          if (!id || (anchor && ![...destination.headingIds.values()].includes(id))) {
            throw new Error(`${document.source}: unresolved in-app anchor ${href}`);
          }
          if (destination.includedIds.has(id)) {
            return `<a href="#${encodeURIComponent(id)}" data-help-view="${destination.view}"${titleAttribute}>${text}</a>`;
          }
        }

        const kind = statSync(resolved).isDirectory() ? 'tree' : 'blob';
        verifyRepositoryTarget(root, revision, path, kind, anchor, document.source, href, destination);
        const encodedPath = path.split(sep).map(encodeURIComponent).join('/');
        const suffix = encodedPath ? `/${encodedPath}` : '';
        return outbound(`${repository}/-/${kind}/${revision}${suffix}${url.search}${url.hash}`);
      },
      image({ href, text, title }) {
        if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) {
          throw new Error(`${document.source}: Help image ${href} must be a local repository asset`);
        }
        const { resolved } = localTarget(root, document.source, href);
        const type = imageTypes.get(extname(resolved).toLowerCase());
        if (!type || !statSync(resolved).isFile()) {
          throw new Error(`${document.source}: unsupported Help image ${href}`);
        }
        watchFile(resolved);
        const data = readFileSync(resolved).toString('base64');
        const titleAttribute = title ? ` title="${escapeHtml(title)}"` : '';
        return `<img src="data:${type};base64,${data}" alt="${escapeHtml(text)}"${titleAttribute}>`;
      },
    },
  });
  return markdown.parser(tokens);
}

/** Build the offline docs from the repository sources, validating emitted links and assets. */
export function buildHelpDocs(directory: string, revision: string, watchFile: (path: string) => void = () => {}): HelpDocs {
  if (!/^[0-9a-f]{40,64}$/i.test(revision)) throw new Error('Help requires the exact source commit SHA');
  const root = realpathSync(directory);
  const read = (file: string) => {
    const path = resolve(root, file);
    watchFile(path);
    return readFileSync(path, 'utf8');
  };
  const { version }: { version: string } = JSON.parse(read('package.json'));
  const guide = indexHeadings('README.md', 'guide', read('README.md'));
  const changelog = indexHeadings('CHANGELOG.md', 'releases', read('CHANGELOG.md'));
  const documents = new Map([[guide.source, guide], [changelog.source, changelog]]);
  const guideTokens = selectGuideSections(guide);
  markIncludedHeadings(guide, guideTokens);
  guide.firstAnchor = guideSections[0];
  const releases = selectReleaseSections(changelog, version);
  return {
    guideHtml: renderDocument(root, revision, guide, guideTokens, documents, watchFile),
    releases: releases.map(({ tokens, ...release }) => ({
      ...release, html: renderDocument(root, revision, changelog, tokens, documents, watchFile, true),
    })),
  };
}

export function helpDocsPlugin(root: string): Plugin {
  const moduleName = 'virtual:help-docs';
  const moduleId = `\0${moduleName}`;
  return {
    name: 'slack-status-bot-help',
    resolveId: id => id === moduleName ? moduleId : undefined,
    load(id) {
      if (id !== moduleId) return;
      const revision = process.env.CI_COMMIT_SHA ?? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
      const documents = buildHelpDocs(root, revision, path => this.addWatchFile(path));
      return `export default ${JSON.stringify(documents)};`;
    },
  };
}
