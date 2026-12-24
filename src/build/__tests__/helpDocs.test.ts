import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildHelpDocs } from '../helpDocs.mjs';

const readme = `
# Project
## Development
DEVELOPER SECTION

## Configuration

### Choose a connection method

| One | Two |
| --- | --- |
| App | Web |

### Connect the bot via Slack app

Use a Setup Link.

### Connect the bot via Slack web

Use the workspace address.

## Usage

[Release notes](CHANGELOG.md)

## For Slack App Admins

### Config Structure
DEVELOPER CONFIG

## Troubleshooting

Find the logs.

### Setup &amp; usage

[Jump to this section](#setup--usage)
`;
const changelog = `
# Changelog

## Unreleased
DRAFT ONLY

## [1.1.0] - Unreleased
FUTURE ONLY

## [1.0.0] - Unreleased

## Added
See [connection method](README.md#choose-a-connection-method).

## [0.9.9] - 2026-01-01

## Added
Previous release content.

## [0.9.10] - 2026-01-02
`;

describe('Help build document checks', () => {
  let directory: string;
  let revision: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'slack-help-docs-'));
    writeFileSync(join(directory, 'README.md'), readme);
    writeFileSync(join(directory, 'CHANGELOG.md'), changelog);
    writeFileSync(join(directory, 'package.json'), '{"version":"1.0.0"}');
    git('init', '--quiet');
    git('add', '--', 'README.md', 'CHANGELOG.md', 'package.json');
    git('-c', 'user.name=Help Tests', '-c', 'user.email=help@example.test', '-c', 'commit.gpgsign=false',
      'commit', '--quiet', '--no-verify', '-m', 'Initial documentation');
    revision = git('rev-parse', 'HEAD');
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('selects the public guide, emits cross-view anchors, and orders installed and past releases', () => {
    const { guideHtml, releases } = buildHelpDocs(directory, revision);
    expect(guideHtml).toContain('<table>');
    expect(guideHtml).not.toContain('DEVELOPER');
    expect(guideHtml).toContain('<h3 id="choose-a-connection-method">');
    expect(guideHtml).toContain('Use a Setup Link.');
    expect(guideHtml).toContain('Use the workspace address.');
    expect(guideHtml).toContain('<a href="#setup--usage" data-help-view="guide">');
    expect(guideHtml).toContain('<a href="#100---unreleased" data-help-view="releases">Release notes</a>');
    expect(releases.map(release => release.version)).toEqual(['1.0.0', '0.9.10', '0.9.9']);
    expect(releases[0].html).toContain('<a href="#choose-a-connection-method" data-help-view="guide">');
    expect(releases[0].html).toContain('<h3 id="added">');
    expect(releases[2].html).toContain('<h3 id="added-1">');
    expect(releases.flatMap(release => release.html).join('')).not.toMatch(/FUTURE ONLY|DRAFT ONLY/);
  });

  it('fails with the source and broken target for required sections, bundled anchors, and local images', () => {
    const readmePath = join(directory, 'README.md');
    writeFileSync(readmePath, readme.replace('## Troubleshooting', '## Support'));
    expect(() => buildHelpDocs(directory, revision)).toThrow('README.md: missing required Help section #troubleshooting');

    writeFileSync(readmePath, readme);
    const changelogPath = join(directory, 'CHANGELOG.md');
    writeFileSync(changelogPath, changelog.replace('#choose-a-connection-method', '#missing-heading'));
    expect(() => buildHelpDocs(directory, revision)).toThrow('CHANGELOG.md: unresolved in-app anchor README.md#missing-heading');

    writeFileSync(changelogPath, changelog);
    writeFileSync(readmePath, readme + '\n![Example](missing.svg)\n');
    expect(() => buildHelpDocs(directory, revision)).toThrow('README.md: unresolved local target missing.svg');
  });

  it('pins non-bundled repo links, embeds local images, and renders unsafe markup as inert text', () => {
    writeFileSync(join(directory, 'setup image.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    writeFileSync(join(directory, 'README.md'), readme + `
[Schema](README.md#config-structure) [Website](https://example.com) [No script](javascript:alert)

![Example](<setup image.svg>)

<script>alert(1)</script>
`);

    const { guideHtml } = buildHelpDocs(directory, revision);
    expect(guideHtml).toContain(`href="https://gitlab.com/wihel_de/slack-status-bot-custom/-/blob/${revision}/README.md#config-structure" target="_blank"`);
    expect(guideHtml).toContain('href="https://example.com/" target="_blank" rel="noreferrer"');
    expect(guideHtml).toContain('src="data:image/svg+xml;base64,');
    expect(guideHtml).toContain('&lt;script&gt;');
    expect(guideHtml).not.toContain('<script>');
    expect(guideHtml).not.toContain('href="javascript:');
  });

  it('rejects browser links to files or headings that only exist in the working tree', () => {
    const readmePath = join(directory, 'README.md');
    writeFileSync(join(directory, 'new-guide.md'), '# New guide');
    writeFileSync(readmePath, readme + '\n[New guide](new-guide.md)\n');
    expect(() => buildHelpDocs(directory, revision)).toThrow('README.md: unresolved repository link new-guide.md');

    writeFileSync(readmePath, readme.replace('### Config Structure', '### Advanced Options') +
      '\n[Advanced options](#advanced-options)\n');
    expect(() => buildHelpDocs(directory, revision)).toThrow('README.md: unresolved repository link #advanced-options');
  });
});
