// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://app.slack.com/workspace-signin"}

import { beforeEach, expect, it, vi, type Mock } from 'vitest';
import { continueInSlackBrowser } from '../slackWebWorkspacePage';

let input: HTMLInputElement;
let submit: Mock<(event: Event) => void>;

beforeEach(() => {
  document.body.innerHTML = `<form>
    <input data-qa="signin_domain_input">
    <button data-qa="submit_team_domain_button" type="submit">Continue</button>
  </form>`;
  input = document.querySelector('input')!;
  const button = document.querySelector('button')!;
  input.checkVisibility = button.checkVisibility = () => true;
  submit = vi.fn((event: Event) => event.preventDefault());
  document.querySelector('form')!.addEventListener('submit', submit);
});

it('continues through Slack’s workspace chooser with the previously verified address', async () => {
  expect(await continueInSlackBrowser('bloggerbutze.slack.com')).toBe(true);
  expect(input.value).toBe('bloggerbutze');
  expect(submit).toHaveBeenCalledOnce();
});

it('does not continue if a different workspace has already been entered', async () => {
  input.value = 'other-workspace';
  expect(await continueInSlackBrowser('bloggerbutze.slack.com')).toBe(false);
  expect(input.value).toBe('other-workspace');
  expect(submit).not.toHaveBeenCalled();
});
