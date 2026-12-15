/**
 * @file frontend/src/App.tsx
 * @stamp 2026-11-16
 * @architectural-role Orchestrator — the composition root: wires the app-wide hooks and renders the shell
 * @description
 * The browser app's one composition root. It owns no state and performs no IO of its own: it calls
 * the four hooks that do — `useTabs` (the open tab set), `useTheme`, `useWorkbenchSelection` (the
 * selection ids, refresh keys and shell flags) and `useAppAuth` (the identity probe, stored key and
 * backup warning) — derives what the shell needs from their output, and renders. Anything that
 * needed a `useState` or a `useEffect` has been moved into those hooks; adding one back here would
 * make this file a second place where app state lives.
 *
 * Two structural rules matter. Every open tab stays mounted, toggled with a CSS class rather than
 * conditional rendering, so switching tabs never loses a scrolled list or a half-filled form; only
 * closing a tab unmounts it. And the app is gated: `UnlockGate` renders until an identity resolves,
 * then the shell — sidebar, tab strip and the active view — with the one-time offsite-backup
 * warning over the top.
 *
 * The view dispatch is a plain conditional per tab type rather than a router, because a tab is the
 * unit of navigation here and the tab list already carries each tab's own state (section, note or
 * book id, draft). `apiKey` is passed down from the auth hook; no view reads auth state itself.
 *
 * @api-declaration
 *   App (default export) — no props. Renders `UnlockGate` while auth is unresolved or locked, then
 *   the shell: `Sidebar`, `TabStrip`, `ViewTitleBar`, the active view for each mounted tab,
 *   `BackupWarningModal` when the backup sidecar is unconfigured and not yet dismissed, and the
 *   two app-wide surfaces mounted once: `DialogHost` and `ToastHost`.
 *
 * @contract
 *   assertions:
 *     purity:          impure (renders a tree whose hooks read local/session storage and call /v1/whoami; this module holds none of that itself)
 *     state_ownership: []
 *     external_io:     []
 */
import './theme/tokens.css';
// The primitives' CSS is imported here, ahead of App.css and of every view's own stylesheet, so the
// cascade matches what it was when the button/input base rules lived on bare elements: a view's own
// class still wins a tie against the primitive default. Without this the tie-break would depend on
// which module happened to import ui/ first.
import './ui/Button.css';
import './ui/Chip.css';
import './ui/Icon.css';
import './ui/Field.css';
import './ui/Layout.css';
import './ui/Text.css';
import './ui/Badge.css';
import './ui/Modal.css';
import './ui/controls.css';
import './ui/dialogs.css';
import './ui/Toast.css';
import './App.css';
import BackupWarningModal from './components/BackupWarningModal';
import Sidebar, { hasSidebarContent } from './components/sidebar/Sidebar';
import TabStrip from './components/TabStrip';
import PluginFailureBanner from './components/PluginFailureBanner';
import ViewTitleBar from './components/ViewTitleBar';
import TimerStrip from './components/temporal/TimerStrip';
import HomePanel from './components/HomePanel';
import UnlockGate from './components/UnlockGate';
import { DialogHost, TextareaSheet, ToastHost } from './ui';

/** View types rendered with bespoke props above. Everything else a package contributes goes
 *  through the generic seam below, so a new add-on view needs no App.tsx edit. Without this
 *  fallback a package could be installed, enabled and listed in the menu while its tab rendered
 *  nothing — which is exactly what happened to Manga. */
const EXPLICIT_PLUGIN_VIEWS = new Set([
  'recipes',
  'mealplan',
  'books',
  'book',
  'irc',
]);
import { useTabs, type TabInstance } from './hooks/useTabs';
import { useTheme } from './hooks/useTheme';
import { usePluginCatalog } from './hooks/usePluginCatalog';
import { pluginView, pluginViewOwner, pluginViewOwnsTitleBar } from './lib/pluginViews';
import { disabledOwnerOf, viewLabel } from './lib/viewRegistry';
import DisabledPluginView from './components/DisabledPluginView';
import { useAppAuth } from './hooks/useAppAuth';
import { useWorkbenchSelection } from './hooks/useWorkbenchSelection';
import CalendarView from './views/CalendarView';
import TimelineView from './views/TimelineView';
import ChatView from './views/ChatView';
import ChecklistsView from './views/ChecklistsView';
import DocumentsView from './views/DocumentsView';
import VisionView from './views/VisionView';
import ListsView from './views/ListsView';
import ShoppingView from './views/ShoppingView';
import NotesView from './views/NotesView';
import PromptStacksView from './views/PromptStacksView';
import UsageView from './views/UsageView';
import ExtensionsView from './views/ExtensionsView';
import SettingsView from './views/SettingsView';
// Every open tab stays mounted (toggled with a CSS class rather than conditional rendering) for
// as long as it's open, so switching between tabs never loses a scrolled list or a half-filled
// form. Only one chat tab exists at a time — opening another chat closes the previous one (see
// useTabs.ts), so its in-progress draft goes with it. Closing a tab does unmount it — any
// local-only draft is gone, same as closing a browser tab — but nothing it was showing is deleted
// server-side.
export default function App() {
  const {
    tabs,
    activeTabId,
    autoClosed,
    openBlank,
    summon,
    openChat,
    updateTab,
    close,
    focus,
    undoAutoClosed,
    dismissAutoClosed,
  } = useTabs();
  const { theme, toggle: toggleTheme } = useTheme();
  const {
    viewMeta,
    setViewMeta,
    railRefreshKey,
    setRailRefreshKey,
    readerImmersive,
    setReaderImmersive,
    sidebarCollapsed,
    setSidebarCollapsed,
    selectedListId,
    setSelectedListId,
    listsRefreshKey,
    setListsRefreshKey,
    selectedNoteId,
    setSelectedNoteId,
    notesRefreshKey,
    setNotesRefreshKey,
  } = useWorkbenchSelection(activeTabId);
  const {
    auth,
    apiKey,
    isAdmin,
    flagged,
    currentUserId,
    showBackupWarning,
    unlock,
    dismissBackupWarning,
    onChangeKey,
  } = useAppAuth();
  // Which add-ons contribute a view, so the menu and the landing deck agree with what actually
  // loaded. Called here rather than lower because hooks must run before the early returns below; the
  // hook itself degrades to core-only on failure, so it never blocks the app.
  const { plugins, loading: pluginsLoading, error: pluginsError } = usePluginCatalog(apiKey);
  if (auth.mode === 'checking') return null;
  if (auth.mode === 'locked') {
    return <UnlockGate onUnlock={unlock} />;
  }
  const activeTab = tabs.find((t) => t.id === activeTabId);
  const sidebarHasContent = hasSidebarContent(activeTab?.type, plugins);
  // A persisted tab whose add-on is off. Named from the catalogue, so the placeholder says what
  // Settings calls the package (`School`) rather than what the view type is called (`seqta`).
  // A loaded but empty catalogue is authoritative: if the static registry knows a package owns this
  // view and the catalogue has no entry for it, the package is gone or disabled. Keep fail-open on a
  // failed catalogue, because then "no entry" means "we could not ask".
  const disabledOwner =
    disabledOwnerOf(activeTab?.type, plugins) ??
    (() => {
      if (pluginsLoading || pluginsError !== null || !activeTab) return undefined;
      const owner = pluginViewOwner(activeTab.type);
      if (!owner) return undefined;
      const known = plugins.some((plugin) =>
        plugin.views.some((view) => view.type === activeTab.type),
      );
      if (known) return undefined;
      return {
        id: owner,
        name: viewLabel(activeTab.type as Parameters<typeof viewLabel>[0]),
        enabled: false,
        views: [],
      };
    })();
  // A package the loader skipped. Named in a banner rather than only in Settings → Plugins, which is
  // admin-gated: the member whose tab just vanished is the one who needs to read this.
  const pluginFailures = plugins
    .filter((plugin): plugin is typeof plugin & { error: string } => typeof plugin.error === 'string' && plugin.error.length > 0)
    .map((plugin) => ({ id: plugin.id, name: plugin.name, reason: plugin.error }));
  return (
    <div className="app">
      <DialogHost />
      <ToastHost />
      {/* One host for every multi-line field's full-screen editor (ui/TextareaSheet.tsx). It
          listens at the document for focus, so no view has to opt in — a field only opts out, with
          `data-no-textarea-sheet`, when it already owns its own editing surface. */}
      <TextareaSheet />
      {showBackupWarning && <BackupWarningModal onDismiss={dismissBackupWarning} />}
      {/* The tab strip is a full-width row above both rails: opening the sidebar changes the
          content area below it, never the tabs' position. It leaves the window entirely while the
          reader is immersive, which is what lets the book use the full height. */}
      {!readerImmersive && (
        <TabStrip
          tabs={tabs}
          activeId={activeTabId}
          activeType={activeTab?.type}
          onSelect={focus}
          onClose={close}
          onNew={openBlank}
          onSummon={summon}
          autoClosed={autoClosed}
          onUndoAutoClose={undoAutoClosed}
          onDismissAutoClose={dismissAutoClosed}
          onChangeKey={onChangeKey}
          plugins={plugins}
        />
      )}
      {!readerImmersive && (
        <PluginFailureBanner
          failures={pluginFailures}
          onOpenExtensions={() => summon('extensions')}
        />
      )}
      <div className="app-body">
        <Sidebar
          apiKey={apiKey}
          activeType={activeTab?.type}
          plugins={plugins}
          collapsed={sidebarCollapsed}
          onToggleCollapsed={() => setSidebarCollapsed((c) => !c)}
          onOpenChat={openChat}
          selectedListId={selectedListId}
          onSelectList={setSelectedListId}
          onDeselectList={() => setSelectedListId(null)}
          listsRefreshKey={listsRefreshKey}
          selectedNoteId={selectedNoteId}
          onSelectNote={setSelectedNoteId}
          onDeselectNote={() => setSelectedNoteId(null)}
          notesRefreshKey={notesRefreshKey}
          onRailChanged={() => setRailRefreshKey((k) => k + 1)}
        />
        <div className="app-main">
        {/* Every tab gets a second title bar. Chat's is its own chat-header (which also carries
            Archive / Canvas / settings actions), and a package view may claim the top of the window
            for itself (pluginViewOwnsTitleBar — Books' reader does), so neither is doubled up here.
            Chat receives the rail toggle as a prop instead.
            The meta is lifted by whichever package view is active: a view that lifts nothing leaves
            the bar bare, so a second view with a status line needs no edit here. */}
        {activeTab?.type !== 'chat' &&
          !(activeTab && pluginViewOwnsTitleBar(activeTab.type)) && (
          <ViewTitleBar
            title={activeTab?.title ?? ''}
            meta={activeTab && pluginView(activeTab.type) ? (viewMeta ?? undefined) : undefined}
            sidebarCollapsed={sidebarCollapsed}
            onToggleSidebar={() => setSidebarCollapsed((c) => !c)}
            hasSidebar={sidebarHasContent}
          />
        )}
        <TimerStrip apiKey={apiKey} />
        {tabs.map((tab) => (
          <div key={tab.id} className={`view-container${tab.id === activeTabId ? '' : ' hidden'}`}>
            {tab.type === 'blank' && (
              <HomePanel
                apiKey={apiKey}
                plugins={plugins}
                onPick={(type) => (type === 'chat' ? openChat() : summon(type))}
              />
            )}
            {tab.type === 'chat' && (
              <ChatView
                apiKey={apiKey}
                chatId={tab.chatId}
                onChatCreated={(chatId, title) => updateTab(tab.id, { chatId, title })}
                onTitleChange={(title) => updateTab(tab.id, { title })}
                onOpenChat={openChat}
                tabId={tab.id}
                sidebarCollapsed={sidebarCollapsed}
                onToggleSidebar={() => setSidebarCollapsed((c) => !c)}
                onPickView={summon}
                plugins={plugins}
              />
            )}
            {tab.type === 'lists' && (
              <ListsView
                apiKey={apiKey}
                selectedListId={selectedListId}
                currentUserId={currentUserId}
                onSelectList={setSelectedListId}
                onChanged={() => setListsRefreshKey((k) => k + 1)}
                onOpenCalendar={() => summon('calendar')}
              />
            )}
            {tab.type === 'shopping' && <ShoppingView apiKey={apiKey} plugins={plugins} />}
            {/* Recipes and Meal Plans are one package's two views (plugins/recipes/ui), rendered
                through the seam like Books and School. Shopping's "generate from meal plan" button
                asks the catalogue before calling that package's tool — see ShoppingView. */}
            {(tab.type === 'recipes' || tab.type === 'mealplan') &&
              (disabledOwner ? (
                <DisabledPluginView name={disabledOwner.name} />
              ) : (() => {
                const View = pluginView(tab.type === 'recipes' ? 'recipes' : 'mealplan');
                if (!View) return null;
                return (
                  <View
                    apiKey={apiKey}
                    active={tab.id === activeTabId}
                    onOpenView={summon}
                    initialTarget={tab.target}
                    onTitleChange={(title: string) => updateTab(tab.id, { title })}
                    flagged={flagged}
                    plugins={plugins}
                  />
                );
              })())}
            {tab.type === 'notes' && (
              <NotesView
                apiKey={apiKey}
                selectedNoteId={selectedNoteId}
                tabId={tab.id}
                onChanged={() => setNotesRefreshKey((k) => k + 1)}
                onOpenCalendar={() => summon('calendar')}
              />
            )}
            {tab.type === 'checklists' && <ChecklistsView apiKey={apiKey} />}
            {tab.type === 'calendar' && <CalendarView apiKey={apiKey} />}
            {tab.type === 'timeline' && <TimelineView apiKey={apiKey} />}
            {tab.type === 'documents' && <DocumentsView apiKey={apiKey} />}
            {/* A view a package supplies is rendered through the plugin seam
                (lib/pluginViews.ts). The app still owns the tab, the section persistence and the
                immersive flag; the package owns what is inside.
                The registry is static, so `pluginView` answers even for a package that is off — the
                code is in the bundle either way. What changes is whether the package LOADED, which
                only the catalogue knows; that is the `disabledOwner` check, and it is why the
                placeholder is keyed off the catalogue rather than off a missing import. */}
            {(tab.type === 'books' || tab.type === 'book' || tab.type === 'irc') &&
              (disabledOwner ? (
                <DisabledPluginView name={disabledOwner.name} />
              ) : (() => {
                const View = pluginView('books');
                if (!View) return null;
                return (
                  <View
                    apiKey={apiKey}
                    active={tab.id === activeTabId}
                    initialSection={
                      tab.booksSection ??
                      (tab.type === 'book' ? 'book' : tab.type === 'irc' ? 'irc' : undefined)
                    }
                    onSectionChange={(section) =>
                      updateTab(tab.id, { booksSection: section as TabInstance['booksSection'] })
                    }
                    readerImmersive={readerImmersive}
                    onReaderImmersiveChange={setReaderImmersive}
                  />
                );
              })())}
            {tab.type === 'vision' && <VisionView apiKey={apiKey} />}
            {/* Any other package view. The explicit branches above exist only because those
                views need bespoke props; this one hands the standard set and is why adding a view
                no longer requires touching this file. */}
            {!EXPLICIT_PLUGIN_VIEWS.has(tab.type) &&
              (() => {
                const View = pluginView(tab.type);
                if (!View) return null;
                if (disabledOwner) return <DisabledPluginView name={disabledOwner.name} />;
                return (
                  <View
                    apiKey={apiKey}
                    active={tab.id === activeTabId}
                    isAdmin={isAdmin}
                    refreshKey={railRefreshKey}
                    readerImmersive={readerImmersive}
                    onReaderImmersiveChange={setReaderImmersive}
                    onMetaChange={setViewMeta}
                    onOpenView={summon}
                    initialSection={tab.section}
                    onSectionChange={(section) =>
                      updateTab(tab.id, { section: section as TabInstance['section'] })
                    }
                    initialTarget={tab.target}
                    onTitleChange={(title: string) => updateTab(tab.id, { title })}
                  />
                );
              })()}
            {tab.type === 'promptstacks' && <PromptStacksView apiKey={apiKey} tabId={tab.id} />}
            {tab.type === 'usage' && <UsageView apiKey={apiKey} isAdmin={isAdmin} />}
            {/* Extensions is a first-class tab, reached from its row in the app menu. Deliberately
                outside SettingsView's admin gate: whether an add-on is working is not a secret, and
                the person whose tab vanished is the one who needs to read this. */}
            {tab.type === 'extensions' && <ExtensionsView apiKey={apiKey} />}
            {tab.type === 'settings' && (
              <SettingsView
                apiKey={apiKey}
                isAdmin={isAdmin}
                theme={theme}
                onToggleTheme={toggleTheme}
                plugins={plugins}
              />
            )}
          </div>
        ))}
        </div>
      </div>
    </div>
  );
}
