import { buyerCriteria } from '@/lib/lvr/consumer';
import type { z } from 'zod';

const labels: Record<keyof z.infer<typeof buyerCriteria>, string> = {
  propertyType: 'Property type', city: 'City', postalCode: 'ZIP code', bedrooms: 'Minimum bedrooms',
  minPrice: 'Minimum price', maxPrice: 'Maximum price', maxMonthlyPayment: 'Maximum monthly payment',
  maxCashToClose: 'Maximum cash to close', maxDownPayment: 'Maximum down payment', maxInterestRate: 'Maximum interest rate (%)', sort: 'Sort preference',
};
const currency = new Intl.NumberFormat('en-US', {style:'currency', currency:'USD', maximumFractionDigits:0});

export function BuyerSearchContext({filters}: {filters: z.infer<typeof buyerCriteria>}) {
  const entries = Object.entries(filters) as [keyof typeof labels, string | number][];
  if (!entries.length) return null;
  return (
    <section>
      <h2>Your search preferences</h2>
      <dl>{entries.map(([key, value]) => (
        <div key={key}>
          <dt>{labels[key]}</dt>
          <dd>{typeof value === 'number' && ['minPrice','maxPrice','maxMonthlyPayment','maxDownPayment','maxCashToClose'].includes(key) ? currency.format(value) : value}</dd>
        </div>
      ))}</dl>
    </section>
  );
}
