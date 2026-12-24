import { fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Help from '../Help';

vi.mock('virtual:help-docs', () => ({
  default: {
    guideHtml: [
      '<h2 id="configuration">Configuration</h2>',
      '<a href="#usage" data-help-view="guide">Jump to usage</a>',
      '<h3 id="choose-a-connection-method">Choose a connection method</h3>',
      '<h2 id="usage">Usage</h2>',
      '<a href="https://example.com/guide" target="_blank" rel="noreferrer">External guide</a>',
    ].join(''),
    releases: [
      {
        version: '2.5.0',
        id: 'release-250',
        title: '2.5.0',
        html: '<a href="#choose-a-connection-method" data-help-view="guide">Compare connection methods</a>',
      },
      { version: '2.4.3', id: 'release-243', title: '2.4.3', html: '<p>Older change</p>' },
    ],
  },
}));

describe('Help navigation', () => {
  const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');

  afterEach(() => {
    if (originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScroll);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  });

  it.each(['2.5.0', '2.5.0+build.1'])('lists the installed release %s first in What’s new', appVersion => {
    render(<Help appVersion={appVersion} />);

    expect(screen.getByRole('button', { name: 'Guide' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: 'Configuration' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'External guide' })).toHaveAttribute('target', '_blank');

    fireEvent.click(screen.getByRole('button', { name: "What's new" }));

    expect(screen.getByRole('button', { name: "What's new" })).toHaveAttribute('aria-pressed', 'true');
    const [current, previous] = screen.getAllByRole('article');
    expect(current).toHaveAttribute('aria-current', 'true');
    expect(within(current).getByRole('heading', { name: /2\.5\.0.*Installed version/ })).toBeVisible();
    expect(within(previous).getByText('Older change')).toBeVisible();
  });

  it('focuses and scrolls to the targeted heading when a release links to the Guide', () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });
    render(<Help appVersion="2.5.0" />);

    fireEvent.click(screen.getByRole('button', { name: "What's new" }));
    fireEvent.click(screen.getByRole('link', { name: 'Compare connection methods' }));

    expect(screen.getByRole('button', { name: 'Guide' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: 'Choose a connection method' })).toHaveFocus();
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'start' });

    fireEvent.click(screen.getByRole('link', { name: 'Jump to usage' }));
    expect(screen.getByRole('heading', { name: 'Usage' })).toHaveFocus();
  });
});
