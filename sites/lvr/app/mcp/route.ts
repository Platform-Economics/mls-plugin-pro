import { getChatGPTUser } from '@/app/chatgpt-auth';
import { consumerInstructions as instructions } from '@/lib/lvr/consumer';
import { callLvrTool, mcpTools } from '@/lib/lvr/mcp';
import { LISTING_RESOURCE_URI, listingResource } from '@/lib/lvr/view';
import { first, json, siteUrl, LvrError } from '@/lib/lvr/store';
import { failure, privateHeaders, readJson } from '@/lib/lvr/http';
export const dynamic='force-dynamic';
const supportedVersions=['2026-07-28','2025-11-25','2025-06-18','2024-11-05'];
const serverInfo={name:'lvr-for-las-vegas-realtors',version:'1.1.0',title:'LVR for the Las Vegas REALTORS'};
const capabilities={tools:{},resources:{},extensions:{'io.modelcontextprotocol/ui':{}}};
export async function POST(request:Request) {
  let id:unknown=null,modern=true;
  try {
    const body=await readJson(request);if(!body||body.jsonrpc!=='2.0'||typeof body.method!=='string')return Response.json({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request'}},{status:400,headers:privateHeaders});
    id=body.id??null;const params=body.params||{};
    modern=(params._meta?.['io.modelcontextprotocol/protocolVersion']||request.headers.get('mcp-protocol-version')||'2026-07-28')==='2026-07-28';
    if(body.method.startsWith('notifications/'))return new Response(null,{status:202,headers:privateHeaders});
    let result:Record<string,unknown>;
    switch(body.method){
      case 'server/discover':result={supportedVersions,capabilities,instructions,_meta:{'io.modelcontextprotocol/serverInfo':serverInfo},ttlMs:0,cacheScope:'private'};break;
      case 'initialize':modern=false;result={protocolVersion:supportedVersions.includes(params.protocolVersion)?params.protocolVersion:'2025-11-25',capabilities,serverInfo,instructions};break;
      case 'ping':result={};break;
      case 'tools/list':result={tools:mcpTools,ttlMs:0,cacheScope:'private'};break;
      case 'resources/list':result={resources:[{uri:LISTING_RESOURCE_URI,name:'LVR attributed listing view',mimeType:'text/html;profile=mcp-app'}],ttlMs:0,cacheScope:'private'};break;
      case 'resources/read': {
        if(params.uri!==LISTING_RESOURCE_URI)throw new LvrError('resource_not_found','This resource does not exist.',404);
        const policy=json<Record<string,unknown>>((await first('SELECT data FROM policies WHERE id=?','association'))?.data,{});
        let origins:string[]=[];try{if(policy.idxIconUrl)origins=[new URL(String(policy.idxIconUrl)).origin];}catch{/* Missing policy keeps the view fail-closed. */}
        result={contents:[listingResource(siteUrl(),origins)]};break;
      }
      case 'tools/call': {
        const user=await getChatGPTUser();if(!user)throw new LvrError('sign_in_required','Sign in with ChatGPT to connect your LVR workspace.',401);
        if(typeof params.name!=='string')throw new LvrError('invalid_tool','A tool name is required.');
        if(params.arguments!==undefined&&(!params.arguments||typeof params.arguments!=='object'||Array.isArray(params.arguments)))throw new LvrError('invalid_arguments','Tool arguments must be a JSON object.');
        result=await callLvrTool(user,params.name,params.arguments||{});break;
      }
      default:return Response.json({jsonrpc:'2.0',id,error:{code:-32601,message:'Method not found'}},{headers:privateHeaders});
    }
    if(modern)result={resultType:'complete',...result};
    return Response.json({jsonrpc:'2.0',id,result},{headers:privateHeaders});
  }catch(e){const error=failure(e);return Response.json({jsonrpc:'2.0',id,result:{...(modern?{resultType:'complete'}:{}),isError:true,content:[{type:'text',text:error.message}],structuredContent:{error:{code:error.code,message:error.message},setupUrl:siteUrl()}}},{headers:privateHeaders});}
}
export function GET(){return new Response('Use POST for MCP JSON-RPC requests.',{status:405,headers:{...privateHeaders,Allow:'POST'}});}
