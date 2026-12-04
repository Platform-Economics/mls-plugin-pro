import { privateHeaders } from '@/lib/lvr/http';
export const dynamic='force-dynamic';
function moved(){return Response.json({ok:false,error:{code:'connection_moved',message:'Use the association Trestle connection at /api/lvr/association-connection. Configure vendors through the approved marketplace.',status:410}},{status:410,headers:privateHeaders});}
export async function GET(){return moved();}
export async function POST(_request?:Request){return moved();}
