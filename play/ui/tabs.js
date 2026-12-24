/** Tab lists: one stop for the Tab key, and the arrows, Home and End go from tab to tab. */

const tabsOf = (list) => [...list.querySelectorAll('[role="tab"]')];

/** Call once. A key chooses the tab it reaches, as a click would. */
export function tabKeys(list) {
  list.addEventListener('keydown', (e) => {
    const tabs = tabsOf(list);
    const at = tabs.indexOf(e.target);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (at === -1 || to === undefined) return;
    e.preventDefault();
    const next = tabs[(to + tabs.length) % tabs.length];
    next.click();
    next.focus();
  });
}

export function chooseTab(list, chosen) {
  for (const tab of tabsOf(list)) {
    tab.setAttribute('aria-selected', String(tab === chosen));
    tab.tabIndex = tab === chosen ? 0 : -1;
  }
}
