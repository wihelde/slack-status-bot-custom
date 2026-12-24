import { useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import helpDocs from 'virtual:help-docs';
import '../styles/Help.css';

const helpViews = [
  { id: 'guide', label: 'Guide' },
  { id: 'releases', label: "What's new" },
] as const;

type HelpView = (typeof helpViews)[number]['id'];

interface HelpLocation {
  view: HelpView;
  heading?: string;
}

/** Render documentation compiled and sanitized during the Vite build. */
function MarkdownContent({ html }: { html: string }) {
  return <div className="help-markdown" dangerouslySetInnerHTML={{ __html: html }} />;
}

export default function Help({ appVersion }: { appVersion: string }) {
  const [location, setLocation] = useState<HelpLocation>({ view: 'guide' });
  const content = useRef<HTMLDivElement>(null);

  // An in-app link may mount a different view, so find its destination after rendering.
  useLayoutEffect(() => {
    if (!location.heading || !content.current) return;
    const heading = Array.from(content.current.querySelectorAll<HTMLElement>('[id]'))
      .find(element => element.id === location.heading);
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'start' });
  }, [location]);

  function showView(view: HelpView) {
    setLocation({ view });
    content.current?.closest('main')?.scrollTo(0, 0);
  }

  function navigateWithinHelp(event: MouseEvent<HTMLDivElement>) {
    const link = event.target instanceof Element ? event.target.closest('a[data-help-view]') : null;
    const view = link?.getAttribute('data-help-view');
    const destination = link?.getAttribute('href');
    if ((view !== 'guide' && view !== 'releases') || !destination?.startsWith('#')) return;

    event.preventDefault();
    setLocation({ view, heading: decodeURIComponent(destination.slice(1)) });
  }

  const [installedVersion] = appVersion.split('+', 1);
  const installed = helpDocs.releases.find(release => release.version === installedVersion);

  return (
    <section className="help-page" aria-labelledby="help-title">
      <header className="help-header">
        <h1 id="help-title">Help</h1>
        <nav className="help-views" aria-label="Help views">
          {helpViews.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={`tab-btn ${location.view === id ? 'active' : ''}`}
              aria-pressed={location.view === id}
              onClick={() => showView(id)}
            >
              {label}
            </button>
          ))}
        </nav>
      </header>
      <div ref={content} data-help-content={location.view} onClick={navigateWithinHelp}>
        {location.view === 'guide' ? (
          <MarkdownContent html={helpDocs.guideHtml} />
        ) : (
          helpDocs.releases.map(release => (
            <article key={release.id} className="help-release" aria-current={release === installed || undefined}>
              <h2 id={release.id}>
                {release.title}
                {release === installed && <span className="help-installed">Installed version</span>}
              </h2>
              <MarkdownContent html={release.html} />
            </article>
          ))
        )}
      </div>
    </section>
  );
}
