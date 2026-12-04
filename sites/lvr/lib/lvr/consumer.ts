import { z } from 'zod';

export const consumerInstructions = 'LVR connects home buyers and sellers with verified local REALTORS in Las Vegas, Henderson, and across Clark County, Nevada. Help consumers choose agents by proximity, area expertise, and available MLS, mortgage, and title and escrow services. Use the chosen agent and authorized MLS feed. Ground searches in property type, location, budget, and sort. Show affordability assumptions and required attribution. Use returned property and agent links to carry search filters. Ask before sharing data or changing agents.';

export const buyerCriteria = z.object({
  propertyType: z.enum(['house', 'condo', 'townhome', 'high-rise', 'manufactured', 'multifamily']).optional(),
  city: z.string().trim().max(100).optional(),
  postalCode: z.string().regex(/^89\d{3}$/).optional(),
  bedrooms: z.number().int().min(0).max(30).optional(),
  minPrice: z.number().min(0).max(1e9).optional(),
  maxPrice: z.number().min(0).max(1e9).optional(),
  maxMonthlyPayment: z.number().positive().max(1e7).optional(),
  maxCashToClose: z.number().min(0).max(1e9).optional(),
  maxDownPayment: z.number().min(0).max(1e9).optional(),
  maxInterestRate: z.number().min(0).max(100).optional(),
  sort: z.enum(['price-asc', 'price-desc', 'newest', 'interest-rate-asc']).optional(),
}).strict();

export const buyerCriteriaFields = {
  propertyType: { type: 'string', enum: ['house', 'condo', 'townhome', 'high-rise', 'manufactured', 'multifamily'] },
  city: { type: 'string', maxLength: 100 },
  postalCode: { type: 'string', pattern: '^89[0-9]{3}$' },
  bedrooms: { type: 'integer', minimum: 0, maximum: 30 },
  minPrice: { type: 'number', minimum: 0, maximum: 1e9 },
  maxPrice: { type: 'number', minimum: 0, maximum: 1e9 },
  maxMonthlyPayment: { type: 'number', exclusiveMinimum: 0, maximum: 1e7 },
  maxCashToClose: { type: 'number', minimum: 0, maximum: 1e9 },
  maxDownPayment: { type: 'number', minimum: 0, maximum: 1e9 },
  maxInterestRate: { type: 'number', minimum: 0, maximum: 100 },
  sort: { type: 'string', enum: ['price-asc', 'price-desc', 'newest', 'interest-rate-asc'] },
};

export function consumerLink(base: string, path: string, input: unknown) {
  const url = new URL(path, base);
  const filters = buyerCriteria.parse(input ?? {});
  for (const [key, value] of Object.entries(filters)) url.searchParams.set(key, String(value));
  return url.toString();
}

export function readBuyerCriteria(query: Record<string, string | string[] | undefined>) {
  const values: Record<string, string | number> = {};
  for (const [key, field] of Object.entries(buyerCriteriaFields)) {
    const value = query[key];
    if (typeof value === 'string' && value !== '') values[key] = field.type === 'string' ? value : Number(value);
  }
  return buyerCriteria.safeParse(values);
}

const money = z.number().min(0).max(1e9);
const affordabilityInputs = z.object({
  price: money.positive(),
  downPayment: money,
  annualInterestRate: z.number().min(0).max(100),
  termYears: z.number().int().min(1).max(50),
  annualPropertyTax: money,
  annualHomeInsurance: money,
  monthlyHoa: money,
  monthlyMortgageInsurance: money,
  maxMonthlyPayment: money.positive().optional(),
}).strict().refine(input => input.downPayment <= input.price, 'Down payment must not exceed the price.');

export const affordabilityFields = {
  price: { type: 'number', exclusiveMinimum: 0, maximum: 1e9 },
  downPayment: { type: 'number', minimum: 0, maximum: 1e9 },
  annualInterestRate: { type: 'number', minimum: 0, maximum: 100 },
  termYears: { type: 'integer', minimum: 1, maximum: 50 },
  annualPropertyTax: { type: 'number', minimum: 0, maximum: 1e9 },
  annualHomeInsurance: { type: 'number', minimum: 0, maximum: 1e9 },
  monthlyHoa: { type: 'number', minimum: 0, maximum: 1e9 },
  monthlyMortgageInsurance: { type: 'number', minimum: 0, maximum: 1e9 },
  maxMonthlyPayment: { type: 'number', exclusiveMinimum: 0, maximum: 1e9 },
};

export function estimateAffordability(raw: unknown) {
  const inputs = affordabilityInputs.parse(raw);
  const {price, downPayment, annualInterestRate, termYears, annualPropertyTax, annualHomeInsurance, monthlyHoa, monthlyMortgageInsurance, maxMonthlyPayment} = inputs;
  const principal = price - downPayment;
  const rate = annualInterestRate / 1200;
  const months = termYears * 12;
  const round = (value: number) => Number(value.toFixed(2));
  const principalAndInterest = round(rate === 0 ? principal / months : principal * rate / -Math.expm1(-months * Math.log1p(rate)));
  const propertyTax = round(annualPropertyTax / 12);
  const homeInsurance = round(annualHomeInsurance / 12);
  const hoa = round(monthlyHoa);
  const mortgageInsurance = round(monthlyMortgageInsurance);
  const total = round(principalAndInterest + propertyTax + homeInsurance + hoa + mortgageInsurance);
  return {
    inputs, principal, monthly: {principalAndInterest, propertyTax, homeInsurance, hoa, mortgageInsurance, total},
    fitsMonthlyBudget: maxMonthlyPayment === undefined ? null : total <= maxMonthlyPayment,
    status: 'estimate', scenario: 'fixed-rate purchase',
  };
}

const clarkCommunities = new Set([
  'las vegas', 'henderson', 'north las vegas', 'boulder city', 'mesquite',
  'laughlin', 'overton', 'logandale', 'moapa', 'moapa valley', 'bunkerville',
  'indian springs', 'searchlight', 'goodsprings', 'jean', 'sandy valley',
  'blue diamond', 'mount charleston', 'enterprise', 'paradise', 'spring valley',
  'sunrise manor', 'summerlin south', 'whitney', 'winchester',
]);

export function isClarkCountyListing(record: Record<string, unknown>) {
  const normalized = (value: unknown) => typeof value === 'string' ? value.trim().toLowerCase() : '';
  const state = normalized(record.StateOrProvince);
  if (state && state !== 'nv' && state !== 'nevada') return false;
  const county = normalized(record.CountyOrParish);
  if (county) return county === 'clark' || county === 'clark county';
  return !!state && clarkCommunities.has(normalized(record.City));
}
