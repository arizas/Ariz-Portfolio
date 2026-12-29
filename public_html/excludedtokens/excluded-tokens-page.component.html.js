export default /*html*/ `<style>
    .token-row {
        display: grid;
        /* minmax(0, …): a long name wraps instead of pushing the button off a phone screen. */
        grid-template-columns: minmax(0, 1fr) auto;
        gap: 0.25rem 1rem;
        align-items: center;
        padding: 0.6rem 0;
        border-bottom: 1px solid var(--bs-border-color, #dee2e6);
        overflow-wrap: anywhere;
    }
    .token-name { font-weight: 600; }
    .token-contract { font-size: 0.75rem; }
    .token-balance { font-size: 0.875rem; font-variant-numeric: tabular-nums; }
    .token-row button { white-space: nowrap; }
</style>
<h3>Excluded tokens</h3>
<p class="text-muted">
    Tokens you do not want to see, such as scam airdrops. They are left out of every page and every
    total, and shown only here. Their stored transactions are not deleted, so including a token again
    brings its whole history back.
</p>
<p class="text-muted small">
    Two kinds are excluded automatically: tokens with a web address in their name, and tokens the price
    service knows have no price. One you include again stays included.
</p>
<p class="text-danger small mb-0">Never visit a web address you find in a token's name.</p>

<div id="loading" class="text-muted mt-3">Loading tokens…</div>
<div id="lists" hidden>
    <h5 class="mt-4">Excluded (<span id="excludedcount"></span>)</h5>
    <div id="excludedlist"></div>
    <h5 class="mt-4">Your other tokens (<span id="othercount"></span>)</h5>
    <div id="otherlist"></div>
</div>
<template id="tokenrowtemplate">
    <div class="token-row">
        <div>
            <div class="token-name"></div>
            <div class="token-contract text-muted"></div>
            <div class="token-balance"></div>
            <div class="token-note text-muted small"></div>
        </div>
        <button class="btn btn-sm btn-outline-secondary"></button>
    </div>
</template>
`;
