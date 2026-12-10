import '@/styles/finance.css';

export function FinanceView() {
  return (
    <div className="crm-finance">
      <div className="crm-finance-inner">
        <header className="crm-finance-header">
          <h1 className="crm-finance-title">Finance</h1>
        </header>

        <section className="crm-finance-workspace" aria-label="Finance workspace" />
      </div>
    </div>
  );
}
