<script lang="ts">
  import { downloadVersion } from '$lib/api/client.js';
  import type { Snippet } from 'svelte';
  import Badge from '$lib/components/ui/Badge.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Icon from '$lib/components/ui/Icon.svelte';
  import { t } from '$lib/i18n/index.js';
  import type { OfflineQuality } from '$lib/stores/offline.svelte.js';
  import { fileDetails, hasWaveform, isDecided, versionTitle, type Reference, type Version } from '$lib/utils/track.js';
  import VersionList from './VersionList.svelte';
  import VersionMeasurements from './VersionMeasurements.svelte';

  let {
    version,
    versions,
    reference = null,
    narrow = false,
    processing = false,
    grow = false,
    canApprove = false,
    canUpload = false,
    canEdit = false,
    canDownload = false,
    isOwner = false,
    offlineAvailable = false,
    offlineDownloading = false,
    offlineProgress = 0,
    onSelect,
    onOpenVersions,
    onUpload,
    onApprove,
    finishCount = 0,
    onFinish = null,
    onCompare,
    onEdit,
    onOfflineDownload,
    onOfflineRemove,
    onBranch,
    onPromote,
    onDelete,
    onMove,
    onSplit,
    player,
    feedback,
  }: {
    version: Version;
    versions: Version[];
    /** The project's reference track, the second comparison in the measurements */
    reference?: Reference | null;
    narrow?: boolean;
    processing?: boolean;
    grow?: boolean;
    canApprove?: boolean;
    canUpload?: boolean;
    /** Label, notes, tempo and key: the uploader of this version or the owner */
    canEdit?: boolean;
    /** Originals are for roles with the download right; the MP3 for offline listening is for everyone */
    canDownload?: boolean;
    isOwner?: boolean;
    offlineAvailable?: boolean;
    offlineDownloading?: boolean;
    offlineProgress?: number;
    onSelect: (version: Version) => void;
    onOpenVersions: () => void;
    onUpload: () => void;
    onApprove: () => void;
    /** Your comments since your last "Fertig" */
    finishCount?: number;
    /** "Fertig mit V4": closes your listening pass, offered to everyone but the uploader */
    onFinish?: (() => void) | null;
    onCompare: () => void;
    onEdit: () => void;
    onOfflineDownload: (quality: OfflineQuality) => void;
    onOfflineRemove: () => void;
    onBranch: () => void;
    onPromote: () => void;
    onDelete: () => void;
    /** Into another track, or a track of its own: the owner, while tidying up */
    onMove?: () => void;
    onSplit?: () => void;
    player: Snippet;
    /** Below the player: your open pass and who has given feedback */
    feedback?: Snippet;
  } = $props();

  const STATUS_VARIANT: Record<string, 'default' | 'success' | 'warning' | 'error' | 'accent'> = {
    approved: 'success',
    rejected: 'error',
  };

  // Placeholder bars that breathe until the worker has computed the real waveform
  const PENDING_BARS = Array.from({ length: 64 }, (_, i) => 30 + (i % 5) * 6);

  let menu = $state<'picker' | 'more' | null>(null);
  // The badge celebrates an approval made right here, not one loaded with the page
  let approvedHere = $state<string | null>(null);

  // The worker still marks a version ready when it can't read the file, it then has no duration
  const unreadable = $derived(version.status === 'ready' && version.duration == null);
  // File details as the worker measured them; bit depth only means something for lossless files
  const details = $derived(fileDetails(version));
  // Nobody can judge a mix that isn't playable yet, or never will be
  const showDecision = $derived(canApprove && !processing && hasWaveform(version) && !isDecided(version));

  function toggle(name: 'picker' | 'more') {
    menu = menu === name ? null : name;
  }

  function pick(action: () => void) {
    menu = null;
    action();
  }

  function openPicker() {
    if (narrow) onOpenVersions();
    else toggle('picker');
  }

  function handleWindowClick(e: MouseEvent) {
    if (!(e.target as Element).closest('.menu-root')) menu = null;
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') menu = null;
  }
</script>

<svelte:window onclick={handleWindowClick} onkeydown={handleKeydown} />

<section class="version-card">
  <div class="head">
    <div class="menu-root">
      <button class="picker" onclick={openPicker} aria-expanded={menu === 'picker'}>
        <b>V{version.versionNumber}</b>
        <span>{versionTitle(version)}</span>
        <Icon name="chevron-down" size={14} />
      </button>
      {#if menu === 'picker'}
        <div class="menu picker-menu">
          <VersionList
            {versions}
            selectedId={version.id}
            {canUpload}
            head
            onSelect={(v) => pick(() => onSelect(v))}
            onUpload={() => pick(onUpload)}
          />
        </div>
      {/if}
    </div>

    <span class="status" class:pop={approvedHere === version.id && version.status === 'approved'}>
      {#if unreadable}
        <Badge variant="warning">{t().track.versionCard.notProcessed}</Badge>
      {:else if processing}
        <Badge><span class="pulse"></span>{t().track.versionCard.status.processing}</Badge>
      {:else}
        <Badge variant={STATUS_VARIANT[version.status] ?? 'default'}>{t().track.versionCard.status[version.status] ?? version.status}</Badge>
      {/if}
    </span>

    <div class="actions">
      {#if showDecision}
        <Button
          variant="ghost"
          size="sm"
          onclick={() => {
            approvedHere = version.id;
            onApprove();
          }}
        >
          <span class="ok"><Icon name="check" size={14} /> {t().track.versionCard.approve}</span>
        </Button>
      {/if}
      {#if onFinish}
        <Button variant={finishCount > 0 ? 'primary' : 'ghost'} size="sm" onclick={onFinish}>
          <Icon name="check" size={14} /> {t().track.versionCard.doneWith(version.versionNumber)}{#if finishCount > 0}{' '}<span class="count">{finishCount}</span>{/if}
        </Button>
      {/if}

      {#if versions.length > 1}
        <button class="icon-btn" title={t().track.versionCard.compareAll} aria-label={t().track.versionCard.compareAll} onclick={onCompare}>
          <Icon name="compare" size={15} />
        </button>
      {/if}

      <div class="menu-root">
        <button class="icon-btn" title={t().track.versionCard.moreActions} aria-label={t().track.versionCard.moreActions} onclick={() => toggle('more')}>
          <Icon name="more" size={16} />
        </button>
        {#if menu === 'more'}
          <div class="menu" role="menu">
            {#if canEdit}
              <button role="menuitem" onclick={() => pick(onEdit)}><Icon name="edit" size={14} /> {t().track.versionCard.labelAndNotes}</button>
            {/if}
            {#if canDownload}
              {#if version.streamFileKey}
                <button role="menuitem" onclick={() => pick(() => downloadVersion(version.id, 'mp3'))}><Icon name="download" size={14} /> {t().track.versionCard.downloadMp3}</button>
              {/if}
              <button role="menuitem" onclick={() => pick(() => downloadVersion(version.id, 'original'))}><Icon name="download" size={14} /> {t().track.versionCard.downloadOriginal}</button>
            {/if}
            {#if offlineAvailable}
              <button role="menuitem" onclick={() => pick(onOfflineRemove)}><Icon name="cloud-check" size={14} /> {t().track.versionCard.removeOffline}</button>
            {:else if offlineDownloading}
              <span class="menu-cap">{t().track.versionCard.offlineDownload(offlineProgress)}</span>
            {:else}
              <button role="menuitem" onclick={() => pick(() => onOfflineDownload('stream'))}><Icon name="cloud-download" size={14} /> {t().track.versionCard.saveOfflineMp3}</button>
              {#if canDownload}
                <button role="menuitem" onclick={() => pick(() => onOfflineDownload('original'))}><Icon name="cloud-download" size={14} /> {t().track.versionCard.saveOfflineOriginal}</button>
              {/if}
            {/if}
            {#if canUpload}
              <button role="menuitem" onclick={() => pick(onBranch)}><Icon name="git-branch" size={14} /> {t().track.versionCard.uploadVariant}</button>
            {/if}
            {#if canApprove && version.branchLabel}
              <button role="menuitem" onclick={() => pick(onPromote)}><Icon name="arrow-up" size={14} /> {t().track.versionCard.makeMain}</button>
            {/if}
            {#if isOwner && onMove && onSplit}
              <hr />
              <button role="menuitem" onclick={() => pick(onMove)}><Icon name="folder-move" size={14} /> {t().tidy.moveVersion}</button>
              {#if versions.length > 1}
                <button role="menuitem" onclick={() => pick(onSplit)}><Icon name="split" size={14} /> {t().tidy.splitVersion}</button>
              {/if}
            {/if}
            {#if isOwner}
              <hr />
              <button role="menuitem" class="danger" onclick={() => pick(onDelete)}><Icon name="trash" size={14} /> {t().track.versionCard.versionToTrash}</button>
              <span class="menu-hint">{t().track.versionCard.trashHint}</span>
            {/if}
          </div>
        {/if}
      </div>
    </div>
  </div>

  {#if showDecision && version.openCommentCount > 0}
    <p class="open-hint">
      {t().track.versionCard.openPoints(version.openCommentCount, version.versionNumber)}
    </p>
  {/if}
  {#if version.notes}
    <p class="notes"><span>{t().track.versionCard.new}</span>{version.notes}</p>
  {/if}
  {#if unreadable}
    <div class="unreadable" role="alert">
      <b>{t().track.versionCard.cannotProcess}</b>
      <p>{t().track.versionCard.noWaveform(version.originalFileName)}</p>
      <div class="retry-actions">
        {#if canUpload}<Button size="sm" onclick={onUpload}>{t().track.versionCard.uploadAgain}</Button>{/if}
        {#if isOwner}<Button size="sm" variant="secondary" onclick={onDelete}>{t().track.versionCard.versionToTrash}</Button>{/if}
      </div>
    </div>
  {/if}
  {#if version.rejectionReason}
    <p class="reason">{t().track.versionCard.rejected(version.rejectionReason)}</p>
  {/if}

  {#if processing}
    <div class="player pending">
      <div class="pending-row">
        <button class="pending-play" disabled aria-label={t().track.player.play}><Icon name="play" size={24} /></button>
        <div class="breath" aria-hidden="true">
          {#each PENDING_BARS as h, i}<i style="height: {h}%; animation-delay: {i * 30}ms"></i>{/each}
        </div>
      </div>
      <p class="pending-hint">
        {t().track.versionCard.pendingHint}
      </p>
    </div>
  {:else if !unreadable}
    <div class="player" class:grow>{@render player()}</div>
    {#if details.length}
      <p class="file">{#each details as d, i}{#if i}<span aria-hidden="true">·</span>{/if}<span title={d.title}>{d.text}</span>{/each}</p>
    {/if}
    {#if version.measurements}
      <VersionMeasurements version={{ ...version, measurements: version.measurements }} {versions} {reference} />
    {/if}
  {/if}
  {@render feedback?.()}
</section>

<style>
  .unreadable { margin-top: var(--space-4); padding: var(--space-4); border: 1px solid var(--color-border-hover); border-radius: var(--radius-md); }
  .unreadable b { color: var(--color-warning); }
  .unreadable p { color: var(--color-text-secondary); overflow-wrap: anywhere; }
  .retry-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
  .version-card {
    background: var(--color-bg-raised);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
    padding: var(--space-4) var(--space-5) var(--space-5);
  }

  .head {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-3);
  }

  .menu-root {
    position: relative;
    min-width: 0;
  }

  .picker {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    max-width: 100%;
    height: 36px;
    padding: 0 var(--space-3);
    border: 1px solid var(--color-border-hover);
    border-radius: var(--radius-md);
    background: var(--color-bg-base);
    color: var(--color-text-primary);
    font-family: inherit;
    font-size: var(--text-sm);
    cursor: pointer;
  }

  .picker b {
    font-family: var(--font-display);
    font-weight: 800;
    font-stretch: 78%;
    font-size: 1.25rem;
  }

  .picker span {
    color: var(--color-text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .picker :global(svg) {
    flex-shrink: 0;
    color: var(--color-text-tertiary);
  }

  .actions {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: var(--space-1);
  }

  .ok {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--color-success);
  }

  /* Comments the next "Fertig" sends */
  .count {
    padding: 0 6px;
    min-width: 18px;
    line-height: 18px;
    border-radius: var(--radius-full);
    background: var(--color-warning);
    color: var(--color-on-accent);
    font-size: var(--text-xs);
    font-weight: 700;
  }

  .icon-btn {
    width: 32px;
    height: 32px;
    display: inline-grid;
    place-items: center;
    border: none;
    border-radius: var(--radius-md);
    background: none;
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .icon-btn:hover {
    background: var(--color-bg-subtle);
    color: var(--color-text-primary);
  }

  .menu {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    z-index: var(--z-dropdown);
    min-width: 240px;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    background: var(--color-bg-overlay);
    border: 1px solid var(--color-border-hover);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-md);
  }

  .picker-menu {
    left: 0;
    right: auto;
    min-width: 300px;
    max-height: min(480px, 70vh);
    overflow-y: auto;
    padding: var(--space-3);
  }

  .menu button {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: 8px 10px;
    border: none;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--color-text-secondary);
    font-family: inherit;
    font-size: var(--text-sm);
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
  }

  .menu button:hover {
    background: var(--color-bg-subtle);
    color: var(--color-text-primary);
  }

  .menu .danger {
    color: var(--color-error);
  }

  .menu hr {
    border: none;
    border-top: 1px solid var(--color-border);
    margin: 4px;
  }

  .menu-cap {
    padding: 6px 10px 4px;
    font-size: var(--text-xs);
    color: var(--color-text-tertiary);
  }

  .menu-hint {
    max-width: 260px;
    padding: 0 10px 6px 32px;
    font-size: var(--text-xs);
    line-height: 1.4;
    color: var(--color-text-tertiary);
  }

  .notes {
    margin: var(--space-3) 0 0;
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .file {
    margin: var(--space-2) 0 0;
    display: flex;
    flex-wrap: wrap;
    gap: 0 var(--space-2);
    font-size: var(--text-xs);
    font-variant-numeric: tabular-nums;
    color: var(--color-text-tertiary);
  }

  .notes span {
    flex-shrink: 0;
    font-size: var(--text-xs);
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--color-text-tertiary);
    font-weight: 600;
  }

  .status {
    display: inline-flex;
    border-radius: var(--radius-full);
  }
  .pop {
    animation: approved 700ms var(--ease-out);
  }
  @keyframes approved {
    0% {
      transform: scale(0.7);
      box-shadow: 0 0 0 0 color-mix(in srgb, var(--color-success) 60%, transparent);
    }
    60% {
      transform: scale(1.12);
      box-shadow: 0 0 0 12px transparent;
    }
    100% {
      transform: scale(1);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .pop {
      animation: none;
    }
  }

  .open-hint {
    margin: var(--space-2) 0 0;
    font-size: var(--text-sm);
    color: var(--color-warning);
  }

  .reason {
    margin: var(--space-2) 0 0;
    padding-left: var(--space-2);
    border-left: 2px solid color-mix(in srgb, var(--color-error) 50%, transparent);
    font-size: var(--text-sm);
    color: var(--color-error);
  }

  .player {
    margin-top: var(--space-4);
  }

  .pulse {
    width: 7px;
    height: 7px;
    margin-right: 6px;
    border-radius: 50%;
    background: var(--color-accent);
    animation: blink 1s infinite;
  }
  @keyframes blink {
    50% {
      opacity: 0.2;
    }
  }

  /* Same size as the WaveformPlayer, so nothing jumps when the real waveform arrives */
  .pending-row {
    display: flex;
    gap: var(--space-5);
    align-items: center;
  }
  .pending-play {
    width: 64px;
    height: 64px;
    flex-shrink: 0;
    display: inline-grid;
    place-items: center;
    padding-left: 4px;
    border: none;
    border-radius: 50%;
    background: var(--color-bg-subtle);
    color: var(--color-text-tertiary);
  }
  .breath {
    flex: 1;
    min-width: 0;
    height: 96px;
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .breath i {
    flex: 1;
    border-radius: 2px;
    background: var(--color-bg-subtle);
    animation: breathe 1.6s ease-in-out infinite;
  }
  @keyframes breathe {
    50% {
      opacity: 0.35;
    }
  }
  .pending-hint {
    margin: var(--space-3) 0 0;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  /* The finished waveform grows in once from the left */
  .grow :global(.waveform) {
    animation: grow-in 900ms var(--ease-out) both;
  }
  @keyframes grow-in {
    from {
      clip-path: inset(0 100% 0 0);
    }
    to {
      clip-path: inset(0 0 0 0);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .pulse,
    .breath i,
    .grow :global(.waveform) {
      animation: none;
    }
  }

  @media (max-width: 540px) {
    .pending-row {
      gap: var(--space-3);
    }
    .pending-play {
      width: 52px;
      height: 52px;
    }
  }

  @media (max-width: 1024px) {
    .version-card {
      padding: var(--space-3) var(--space-4) var(--space-4);
    }

    .actions {
      flex-basis: 100%;
      margin-left: 0;
      justify-content: flex-end;
      flex-wrap: wrap;
    }
  }
</style>
