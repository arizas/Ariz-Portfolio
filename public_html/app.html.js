export default /*html*/ `
<style>
@media print {
    .container {
        width: 100% !important; /* Ensures the container takes full width */
        margin: 0 !important; /* Removes horizontal margins */
        max-width: none !important; /* Ensures there's no max-width limit */
        padding: 0 !important; /* Removes padding if there's any */
        min-width: 0 !important; /* Ensures there's no min-width limit */
        position: static !important; /* Resets position property */
        float: none !important; /* Avoids floating */
        border: none !important; /* Removes any borders */
        box-shadow: none !important; /* Clears box shadows */
    }
}
</style>
<nav class="navbar navbar-expand-md navbar-dark bg-dark">
    <div class="container-fluid">
        <a class="navbar-brand nav-link" href="/">Ariz Portfolio</a>
        <button class="navbar-toggler" type="button" data-bs-toggle="collapse" data-bs-target="#navbarNavAltMarkup"
            aria-controls="navbarNavAltMarkup" aria-expanded="false" aria-label="Toggle navigation">
            <span class="navbar-toggler-icon"></span>
        </button>
        <div class="collapse navbar-collapse" id="navbarNavAltMarkup">
            <div class="navbar-nav">
                <a class="nav-item nav-link" href="/portfolio" data-page="portfolio">Portfolio</a>
                <a class="nav-item nav-link" href="/year-report" data-page="year-report">Year report</a>
                <a class="nav-item nav-link" href="/transactions" data-page="transactions">Transactions</a>
                <a class="nav-item nav-link" href="/staking" data-page="staking">Staking rewards</a>
                <a class="nav-item nav-link" href="/ai-assistant" data-page="ai-assistant">AI assistant</a>
                <div class="nav-item dropdown">
                    <button class="nav-link dropdown-toggle" type="button" aria-expanded="false">Accounts</button>
                    <ul class="dropdown-menu dropdown-menu-dark">
                        <li><a class="dropdown-item" href="/accounts" data-page="accounts">Accounts</a></li>
                        <li><a class="dropdown-item" href="/counterparties" data-page="counterparties">Counterparties</a></li>
                        <li><a class="dropdown-item" href="/access-keys" data-page="access-keys">Access keys</a></li>
                    </ul>
                </div>
                <div class="nav-item dropdown">
                    <button class="nav-link dropdown-toggle" type="button" aria-expanded="false">Settings</button>
                    <ul class="dropdown-menu dropdown-menu-dark">
                        <li><a class="dropdown-item" href="/home-currency" data-page="home-currency">Home currency</a></li>
                        <li><a class="dropdown-item" href="/storage" data-page="storage">Storage</a></li>
                        <li><a class="dropdown-item" href="/excluded-tokens" data-page="excluded-tokens">Excluded tokens</a></li>
                        <li><a class="dropdown-item" href="/arizcredits" data-page="arizcredits">Ariz credits</a></li>
                    </ul>
                </div>
                <button id="loginbutton" class="nav-item nav-button">Login</button>
            </div>
        </div>
    </div>
    
</nav>
<br />
<div class="container" id="mainContainer">
    <daily-update></daily-update>
    <div class="px-3 py-4 py-md-5 text-center">
        <h1 class="display-5 fw-bold">Ariz Portfolio</h1>
        <p class="lead text-muted mx-auto" style="max-width: 640px;">
            An overview of one or more NEAR accounts: holdings, transactions, staking rewards,
            and a year report with profit and loss, valued in the currency you choose.
        </p>
    </div>

    <div class="row g-3 g-md-4">
        <div class="col-md-4">
            <div class="card h-100 border-0 shadow-sm">
                <div class="card-body">
                    <i class="bi bi-wallet2 fs-3"></i>
                    <h6 class="card-title mt-2 fw-semibold">Holdings</h6>
                    <p class="card-text text-muted small mb-0">
                        NEAR, staked NEAR, fungible tokens, and NEAR Intents holdings, including
                        confidential ones, shown across all your accounts and over time.
                    </p>
                </div>
            </div>
        </div>
        <div class="col-md-4">
            <div class="card h-100 border-0 shadow-sm">
                <div class="card-body">
                    <i class="bi bi-file-earmark-text fs-3"></i>
                    <h6 class="card-title mt-2 fw-semibold">Year report</h6>
                    <p class="card-text text-muted small mb-0">
                        Daily balances, staking rewards, deposits and withdrawals, and
                        First-In-First-Out profit and loss, with yearly totals. Counterparties can
                        be classified, for example as income or expense.
                    </p>
                </div>
            </div>
        </div>
        <div class="col-md-4">
            <div class="card h-100 border-0 shadow-sm">
                <div class="card-body">
                    <i class="bi bi-shield-lock fs-3"></i>
                    <h6 class="card-title mt-2 fw-semibold">Data and keys</h6>
                    <p class="card-text text-muted small mb-0">
                        You sign in with a wallet signature; Ariz cannot move your funds. Your data
                        is stored in your browser as a git repository. Syncing to the server is
                        end-to-end encrypted, and you can clone the repository yourself.
                    </p>
                </div>
            </div>
        </div>
    </div>

    <div class="alert alert-light border mt-4 mb-2 small text-muted" role="alert">
        <strong>Disclaimer.</strong>
        This tool is not financial, investment, or tax advice. It helps you prepare tax and
        accounting reports, but does not claim that its output complies with the rules in your
        jurisdiction. Reports are based on your configuration and the software's calculations, and
        on-chain data can be incomplete or ambiguous: review the numbers and make sure all relevant
        data is included. You are responsible for the final report.
        Your data stays in your custody: server-side storage is a convenience for syncing between
        devices, and encrypted data can never be read or recovered by the operator, so keep your own
        copy of your data and your encryption key.
        The source code is open and available at
        <a href="https://github.com/arizas/Ariz-Portfolio" target="_blank" rel="noopener noreferrer">
            <i class="bi bi-github"></i> github.com/arizas/Ariz-Portfolio</a>.
    </div>
</div>
`;