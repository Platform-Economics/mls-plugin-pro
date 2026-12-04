import { ProviderError,validateEndpoint } from './security';

export const TRESTLE_API_URL='https://api.cotality.com/trestle/odata';
export const TRESTLE_TOKEN_URL='https://api.cotality.com/trestle/oidc/connect/token';
export function validateTrestleApiUrl(value:string=TRESTLE_API_URL):string{
  const normalized=validateEndpoint(value).replace(/\/$/,'');
  if(normalized!==TRESTLE_API_URL)throw new ProviderError('TRESTLE_ENDPOINT_NOT_ALLOWED','Use the approved Trestle API URL: '+TRESTLE_API_URL+'.',400);
  return normalized;
}
