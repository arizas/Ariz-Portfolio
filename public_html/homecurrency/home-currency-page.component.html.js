export default /*html*/ `
<h3>Home currency</h3>
<p class="text-muted">
    The currency everything is valued in: the portfolio, the year report and, when you turn it on, staking rewards.
</p>
<home-currency-form></home-currency-form>
<p class="text-muted small mt-4 mb-0">
    Changing it recalculates every report, earlier years included, in the new currency. Prices in it are fetched
    the first time they are needed, so the first report can take a while. Custom exchange rates belong to the
    currency they were set in: they are kept, but do not apply in another one.
</p>
`;
