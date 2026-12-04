---
name: home-affordability
description: Estimate monthly housing costs for buyers in Las Vegas, Henderson, and Clark County and compare the estimate with the buyer's payment cap.
---

# Home affordability

1. Start with the buyer's monthly payment cap, available down payment, and rate ceiling when supplied. Reuse the selected listing price or ask for a scenario price. Keep a buyer-selected cash-to-close cap distinct from down payment and savings. Reuse limits already supplied and apply the buyer's latest changes. Keep the property's city, ZIP and search filters available for link continuity.
2. Gather a fixed interest rate and term, annual property tax and home insurance, monthly HOA dues, and monthly mortgage insurance. Prefer verified listing facts and actual mortgage provider inputs when available. Ask for missing inputs or use explicitly stated scenario assumptions. If costs are missing, mark budget fit unknown. Any partial subtotal is illustrative. Skip income and credit intake in discovery.
3. Call `lvr_estimate_home_affordability` with the explicit inputs. Show principal and interest, tax, insurance, HOA, mortgage insurance, the total, and the result against the buyer's payment cap if provided. Identify source versus scenario inputs. Check down payment and rate ceilings separately when provided.
4. Label the result as an estimate for a fixed-rate purchase. A connected professional can supply loan-specific figures. Use an assumption or title provider only when LVR identifies a connected capability. Keep closing fees outside this monthly estimate.
5. Return the original authorized LVR property and chosen agent links with their search criteria intact when available.
