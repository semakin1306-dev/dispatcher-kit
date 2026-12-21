// Этот сервер живёт внутри внешней песочницы одного ревью. Единственный источник — проверенная копия.
import fs from "node:fs"
import path from "node:path"
import {createInterface} from "node:readline"
import {pathToFileURL} from "node:url"
import {mask} from "../factory.mjs"

const tool = {
  name:"read_snapshot",description:"Чтение строк файла текущего снимка по относительному пути. Нумерация с 1. До 160 строк. Поиск по буквальной подстроке match.",
  inputSchema:{type:"object",properties:{file:{type:"string"},start:{type:"integer",minimum:1},count:{type:"integer",minimum:1,maximum:160},match:{type:"string"}},
    required:["file"],additionalProperties:false},
  annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},
}

export function readSnapshot(root,{file,start=1,count=80,match=""}) {
  if(typeof file!=="string"||file.split("/").some(f=>!f||f==="."||f===".."||f.toLowerCase()===".git"||f.includes(":"))||file.includes("\\")) throw Error()
  if(!Number.isSafeInteger(start)||start<1||!Number.isSafeInteger(count)||count<1||count>160||typeof match!=="string") throw Error()
  // Временный каталог ОС может иметь псевдоним. Внутри снимка ссылки запрещены.
  if(fs.lstatSync(root).isSymbolicLink()) throw Error()
  const real=fs.realpathSync(root), src=path.resolve(real,file)
  if(path.relative(real,src).split(path.sep).join("/")!==file||fs.realpathSync(src)!==src) throw Error()
  const st=fs.lstatSync(src)
  if(!st.isFile()||st.size>2**20) throw Error()
  const text=fs.readFileSync(src,"utf8")
  if(text.includes("\0")) throw Error()
  const lines=mask(text).split(/\r?\n/), out=[]
  let size=0
  for(let i=start-1;i<lines.length&&out.length<count;i++) {
    if(match&&!lines[i].includes(match))continue
    const s=(i+1)+" "+lines[i].slice(0,1000)+(lines[i].length>1000?"…":"")
    if(size+s.length>12000){out.push("Продолжение со строки "+(i+1));break}
    out.push(s)
    size+=s.length+1
  }
  return out.join("\n")||"Нет строк"
}

export function reply({id,method,params}) {
  if(id===undefined)return
  const head={jsonrpc:"2.0",id}
  if(method==="initialize")return {...head,result:{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"snapshot",version:"1.0.0"}}}
  if(method==="ping")return {...head,result:{}}
  if(method==="tools/list")return {...head,result:{tools:[tool]}}
  if(method==="tools/call"&&params?.name===tool.name){
    try{return {...head,result:{content:[{type:"text",text:readSnapshot("/review",params.arguments)}]}}}
    catch{return {...head,result:{isError:true,content:[{type:"text",text:"Нет доступа к строкам снимка"}]}}}
  }
  return {...head,error:{code:-32601,message:"Метод недоступен"}}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  for await (const line of createInterface({input:process.stdin})) {
    try{const r=reply(JSON.parse(line));if(r)process.stdout.write(JSON.stringify(r)+"\n")}
    catch{process.stdout.write('{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"JSON"}}\n')}
  }
}
