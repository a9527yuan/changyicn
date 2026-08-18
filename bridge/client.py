from __future__ import annotations
import base64, binascii, ipaddress, json, os, secrets, socket, time, urllib.error, urllib.parse, urllib.request
from dataclasses import dataclass, field
from typing import Callable, Protocol

MAX_RESULT_BYTES=40*1024*1024
MAX_REFERENCE_BYTES=60*1024*1024
MAX_JSON_BYTES=60*1024*1024
PNG_MAGIC=b'\x89PNG\r\n\x1a\n'
class ImageResultError(RuntimeError): pass
class LocalApiError(RuntimeError):
    def __init__(self,status:int,message:str):
        self.status=int(status)
        self.error_kind=(
            'authentication' if self.status in (401,403)
            else 'rate_limit' if self.status==429
            else 'upstream' if self.status in (408,500,502,503,504)
            else None
        )
        super().__init__(message)
class Transport(Protocol):
    def request(self,method:str,url:str,headers=None,body=None): ...

def validate_public_https_url(url:str)->None:
    try: parsed=urllib.parse.urlsplit(url)
    except ValueError as exc: raise ImageResultError('invalid result URL') from exc
    if parsed.scheme!='https' or not parsed.hostname or parsed.username or parsed.password:
        raise ImageResultError('result URL must be public HTTPS')
    host=parsed.hostname.lower()
    if host=='localhost' or host.endswith('.localhost'):
        raise ImageResultError('result URL host is not public')
    try: literal=ipaddress.ip_address(host)
    except ValueError: literal=None
    if literal is not None and not literal.is_global:
        raise ImageResultError('result URL host is not public')
    try: addresses=socket.getaddrinfo(host,parsed.port or 443,type=socket.SOCK_STREAM)
    except OSError as exc: raise ImageResultError('result URL DNS lookup failed') from exc
    for entry in addresses:
        ip=ipaddress.ip_address(entry[4][0])
        if not ip.is_global:
            raise ImageResultError('result URL resolves to a non-public address')

def _require_trusted_host(url,trusted_hosts):
    host=(urllib.parse.urlsplit(url).hostname or '').lower()
    if not trusted_hosts or not any(host==trusted or host.endswith('.'+trusted) for trusted in trusted_hosts):
        raise ImageResultError('result URL host is not operator trusted')
class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None
class UrlTransport:
    def __init__(self,default_timeout_seconds=180): self.default_timeout_seconds=default_timeout_seconds
    def request(self,method,url,headers=None,body=None,max_response_bytes=MAX_JSON_BYTES,timeout_seconds=None):
        request_headers=dict(headers or {})
        if not any(key.lower()=='user-agent' for key in request_headers): request_headers['User-Agent']='Changyi-Local-Image-Bridge/1.0'
        req=urllib.request.Request(url,data=body,headers=request_headers,method=method)
        timeout=self.default_timeout_seconds if timeout_seconds is None else timeout_seconds
        with urllib.request.urlopen(req,timeout=timeout) as response:
            data=response.read(max_response_bytes+1)
            if len(data)>max_response_bytes: raise ImageResultError("response exceeds configured size limit")
            return response.status,data,dict(response.headers)
    def download_result(self,url,validator,trusted_hosts):
        opener=urllib.request.build_opener(_NoRedirect)
        current=url
        for _ in range(6):
            _require_trusted_host(current,trusted_hosts); validator(current); req=urllib.request.Request(current,method='GET')
            try: response=opener.open(req,timeout=180)
            except urllib.error.HTTPError as exc:
                if exc.code in (301,302,303,307,308):
                    location=exc.headers.get('Location')
                    if not location: raise ImageResultError('result redirect has no location')
                    current=urllib.parse.urljoin(current,location); continue
                raise
            with response:
                ctype=response.headers.get_content_type()
                if ctype!='image/png': raise ImageResultError('result URL did not return image/png')
                data=response.read(MAX_RESULT_BYTES+1)
                if len(data)>MAX_RESULT_BYTES: raise ImageResultError('result image exceeds 40 MiB')
                return data
        raise ImageResultError('too many result URL redirects')

def retry_delay(index:int)->int: return 30 if index==0 else 60
def image_size(ratio:str,*,allow_source:bool)->str:
    sizes={'square':'1024x1024','landscape':'1536x1024','wide':'1536x1024','portrait':'1024x1536'}
    if ratio=='source' and allow_source:return 'auto'
    if ratio not in sizes:raise ValueError(f'unsupported image ratio: {ratio}')
    return sizes[ratio]
def _mime(data:bytes)->str:
    if data.startswith(b'\x89PNG\r\n\x1a\n'): return 'image/png'
    if data.startswith(b'\xff\xd8\xff'): return 'image/jpeg'
    if len(data)>=12 and data[:4]==b'RIFF' and data[8:12]==b'WEBP': return 'image/webp'
    return 'application/octet-stream'
def _token(value:str)->str:
    return ''.join(c for c in value if c.isalnum() or c in '[]_.-') or 'file'
def _multipart(fields,images):
    boundary='----Changyi'+secrets.token_hex(12); chunks=[]
    for name,value in fields.items(): chunks.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{_token(name)}"\r\n\r\n{value}\r\n'.encode())
    for field_name,file_name,content in images:
        chunks.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{_token(field_name)}"; filename="{_token(file_name)}"\r\nContent-Type: {_mime(content)}\r\n\r\n'.encode()); chunks.append(content); chunks.append(b'\r\n')
    chunks.append(f'--{boundary}--\r\n'.encode()); return b''.join(chunks),f'multipart/form-data; boundary={boundary}'

@dataclass(repr=False)
class BridgeClient:
    worker_url:str; bridge_key:str; api_key:str; transport:Transport=field(default_factory=UrlTransport); local_api:str='http://127.0.0.1:8317/v1'; result_url_validator:Callable[[str],None]=validate_public_https_url; trusted_result_hosts:tuple[str,...]=field(default_factory=lambda:tuple(x.strip().lower() for x in os.environ.get('CLI_PROXY_RESULT_HOSTS','').split(',') if x.strip())); local_api_timeout_seconds:int=1800; image_observer:Callable[[dict],None]|None=field(default=None,repr=False); image_node_provider:Callable[[],str|None]|None=field(default=None,repr=False); last_image_node:str|None=field(default=None,init=False,repr=False); _last_image_api_error:BaseException|None=field(default=None,init=False,repr=False)
    def __repr__(self):return f'BridgeClient(worker_url={self.worker_url!r}, credentials=<hidden>)'
    def _local_request(self,method,url,headers,body):
        if isinstance(self.transport,UrlTransport):
            return self.transport.request(method,url,headers,body,timeout_seconds=self.local_api_timeout_seconds)
        return self.transport.request(method,url,headers,body)
    def _decode_image_result(self,raw:bytes)->bytes:
        if len(raw)>MAX_JSON_BYTES: raise ImageResultError('image API JSON exceeds 60 MiB')
        try: payload=json.loads(raw)
        except (ValueError,UnicodeDecodeError) as exc: raise ImageResultError('invalid image API JSON') from exc
        if not isinstance(payload,dict) or not isinstance(payload.get('data'),list) or not payload['data'] or not isinstance(payload['data'][0],dict): raise ImageResultError('invalid image API result shape')
        item=payload['data'][0]
        if 'b64_json' in item:
            if not isinstance(item['b64_json'],str): raise ImageResultError('invalid base64 image result')
            try: result=base64.b64decode(item['b64_json'],validate=True)
            except (binascii.Error,ValueError) as exc:raise ImageResultError('invalid base64 image result') from exc
            if len(result)>MAX_RESULT_BYTES: raise ImageResultError('decoded PNG exceeds 40 MiB')
            if not result.startswith(PNG_MAGIC): raise ImageResultError('image result is not PNG')
            return result
        if 'url' in item:
            if not isinstance(item['url'],str) or not item['url']:raise ImageResultError('invalid image result URL')
            url=item['url']; host=(urllib.parse.urlsplit(url).hostname or '').lower()
            if not self.trusted_result_hosts or not any(host==trusted or host.endswith('.'+trusted) for trusted in self.trusted_result_hosts): raise ImageResultError('result URL host is not operator trusted')
            self.result_url_validator(url)
            if hasattr(self.transport,'download_result'):
                result=self.transport.download_result(url,self.result_url_validator,self.trusted_result_hosts)
                if len(result)>MAX_RESULT_BYTES: raise ImageResultError('result image exceeds 40 MiB')
                if not result.startswith(PNG_MAGIC): raise ImageResultError('image result is not PNG')
                return result
            status,result,headers=self.transport.request('GET',url)
            ctype=next((v for k,v in headers.items() if k.lower()=='content-type'),'').split(';')[0].lower()
            if status!=200 or ctype!='image/png':raise ImageResultError('result URL did not return image/png')
            if len(result)>MAX_RESULT_BYTES:raise ImageResultError('result image exceeds 40 MiB')
            if not result.startswith(PNG_MAGIC):raise ImageResultError('image result is not PNG')
            return result
        raise ImageResultError('image API result has neither base64 data nor URL')
    def claim(self):
        status,body,_=self.transport.request('POST',f"{self.worker_url.rstrip('/')}/api/bridge/claim",{'X-Bridge-Key':self.bridge_key,'Content-Type':'application/json'},b'{}')
        if status!=200:raise RuntimeError(f'claim failed: HTTP {status}')
        try: payload=json.loads(body)
        except ValueError as exc:raise RuntimeError('claim returned invalid JSON') from exc
        if not isinstance(payload,dict):raise RuntimeError('claim returned invalid shape')
        return payload.get('step')
    def models(self):
        status,body,_=self.transport.request('GET',f"{self.local_api.rstrip('/')}/models",{'Authorization':f'Bearer {self.api_key}'})
        if status!=200:raise RuntimeError(f'model discovery failed: HTTP {status}')
        try: payload=json.loads(body)
        except ValueError as exc:raise RuntimeError('model discovery returned invalid JSON') from exc
        values=payload.get('data') if isinstance(payload,dict) else None
        if not isinstance(values,list) or len(values)>500:raise RuntimeError('model discovery returned invalid shape')
        result=[]
        for item in values:
            ident=item.get('id') if isinstance(item,dict) else None
            if not isinstance(ident,str) or not ident or len(ident)>128:raise RuntimeError('model discovery returned invalid model id')
            result.append(ident)
        return result
    def heartbeat(self,models,claim_token=None,runtime=None):
        payload={'models':models,'timestamp':int(time.time()),'claimToken':claim_token}
        if isinstance(runtime,dict):
            for key in ('mode','maxWorkers','activeWorkers','degradedUntil','degradeReason','authBlocked'):
                if key in runtime: payload[key]=runtime[key]
        body=json.dumps(payload,separators=(',',':')).encode()
        if len(body)>65536:raise RuntimeError('heartbeat payload too large')
        status,_,_=self.transport.request('POST',f"{self.worker_url.rstrip('/')}/api/bridge/heartbeat",{'X-Bridge-Key':self.bridge_key,'Content-Type':'application/json'},body)
        if status!=200:raise RuntimeError(f'heartbeat failed: HTTP {status}')
    def renew(self,step_id,claim_token):
        body=json.dumps({'stepId':step_id,'claimToken':claim_token},separators=(',',':')).encode()
        status,_,_=self.transport.request('POST',f"{self.worker_url.rstrip('/')}/api/bridge/renew",{'X-Bridge-Key':self.bridge_key,'Content-Type':'application/json'},body)
        if status!=200:raise RuntimeError(f'lease renewal failed: HTTP {status}')
    def _observed_image_call(self,endpoint,action):
        self._last_image_api_error=None
        started=time.monotonic();succeeded=False;node=None;node_provider=self.image_node_provider
        if node_provider is not None:
            try:node=node_provider()
            except Exception:pass
        self.last_image_node=node
        try:
            result=action();succeeded=True
            return result
        except Exception as exc:
            self._last_image_api_error=exc
            raise
        finally:
            if self.image_observer is not None:
                try:
                    event={'endpoint':endpoint,'startedAt':started,'completedAt':time.monotonic(),'succeeded':succeeded}
                    if node_provider is not None:event['node']=node
                    self.image_observer(event)
                except Exception:
                    pass
    def generate(self,prompt,model,ratio):
        payload={'prompt':prompt,'model':model,'n':1,'response_format':'b64_json'}
        if ratio!='auto': payload['size']=image_size(ratio,allow_source=False)
        body=json.dumps(payload).encode()
        def action():
            status,raw,_=self._local_request('POST',f"{self.local_api.rstrip('/')}/images/generations",{'Authorization':f'Bearer {self.api_key}','Content-Type':'application/json'},body)
            if status>=400:raise LocalApiError(status,f'local image API returned HTTP {status}')
            return self._decode_image_result(raw)
        return self._observed_image_call('images/generations',action)
    def gemini_image(self,images,prompt,ratio='source'):
        from bridge.gemini_image import GEMINI_IMAGE_MODEL, build_request, decode_response
        if not isinstance(images,list) or len(images)>10:raise ImageResultError('Gemini image accepts 0 to 10 references')
        if any(not isinstance(x,bytes) for x in images):raise ImageResultError('references must be bytes')
        if sum(map(len,images))>MAX_REFERENCE_BYTES:raise ImageResultError('references exceed 60 MiB aggregate limit')
        body=build_request(images,prompt,ratio)
        local_api=self.local_api.rstrip('/')
        root=local_api[:-3] if local_api.endswith('/v1') else local_api
        url=f"{root}/v1beta/models/{GEMINI_IMAGE_MODEL}:generateContent"
        try:
            status,raw,_=self._local_request('POST',url,{'x-goog-api-key':self.api_key,'Content-Type':'application/json'},body)
        except urllib.error.HTTPError as exc:
            try: message=exc.read(MAX_JSON_BYTES).decode(errors='replace')
            except Exception: message=''
            raise LocalApiError(exc.code,message or f'local Gemini API returned HTTP {exc.code}') from exc
        if status>=400:raise LocalApiError(status,f'local Gemini API returned HTTP {status}')
        return decode_response(raw)
    def edit_images(self,images,prompt,model,ratio='source'):
        if not isinstance(images,list) or not images:raise ImageResultError('reference edit requires 1 to 10 images')
        if len(images)>10:raise ImageResultError('reference edit accepts at most 10 images')
        if any(not isinstance(x,bytes) for x in images):raise ImageResultError('references must be bytes')
        if sum(map(len,images))>MAX_REFERENCE_BYTES:raise ImageResultError('references exceed 60 MiB aggregate limit')
        size='auto' if ratio in ('auto','source') else image_size(ratio,allow_source=False)
        uploads=[('image[]',f'{i:02d}_reference.png',x) for i,x in enumerate(images,1)]; body,ctype=_multipart({'prompt':prompt,'model':model,'size':size,'response_format':'b64_json'},uploads)
        def action():
            status,raw,_=self._local_request('POST',f"{self.local_api.rstrip('/')}/images/edits",{'Authorization':f'Bearer {self.api_key}','Content-Type':ctype},body)
            if status>=400:raise LocalApiError(status,f'local image API returned HTTP {status}')
            return self._decode_image_result(raw)
        return self._observed_image_call('images/edits',action)
    def edit(self,product,scene,prompt,model):return self.edit_images([product,scene],prompt,model,'source')
    def download_asset(self,key,max_bytes=MAX_REFERENCE_BYTES):
        encoded=urllib.parse.quote(key,safe='/')
        if isinstance(self.transport,UrlTransport):
            status,body,_=self.transport.request('GET',f"{self.worker_url.rstrip('/')}/api/bridge/assets/{encoded}",{'X-Bridge-Key':self.bridge_key},max_response_bytes=max_bytes)
        else:
            status,body,_=self.transport.request('GET',f"{self.worker_url.rstrip('/')}/api/bridge/assets/{encoded}",{'X-Bridge-Key':self.bridge_key})
            if len(body)>max_bytes:raise ImageResultError('reference assets exceed 60 MiB aggregate limit')
        if status!=200:raise RuntimeError(f'asset download failed: HTTP {status}')
        return body
    def download_assets(self,keys,max_bytes=MAX_REFERENCE_BYTES):
        if not isinstance(keys,list) or len(keys)>4 or any(not isinstance(key,str) or not key for key in keys):
            raise ImageResultError('supportReferenceAssetKeys must contain 0 to 4 strings')
        remaining=max_bytes; images=[]
        for key in keys:
            image=self.download_asset(key,max_bytes=remaining)
            remaining-=len(image)
            if remaining<0:raise ImageResultError('support references exceed 60 MiB aggregate limit')
            images.append(image)
        return images
    def _report(self,method,url,headers,body,attempts):
        last=0
        for _ in range(attempts):
            status,_,_=self.transport.request(method,url,headers,body);last=status
            if status==200:return
            if status not in (408,429,500,502,503,504):break
        raise RuntimeError(f'terminal report failed: HTTP {last}')
    def complete(self,step_id,image,claim_token=None,attempts=3,content_type='image/png'):
        if content_type not in ('image/jpeg','image/png','image/webp'):raise ValueError('invalid result content type')
        headers={'X-Bridge-Key':self.bridge_key,'Content-Type':content_type}
        if claim_token:headers['X-Claim-Token']=claim_token
        self._report('PUT',f"{self.worker_url.rstrip('/')}/api/bridge/steps/{step_id}/result",headers,image,attempts)
    def fail(self,step_id,error,claim_token=None,attempts=3,status=None,error_kind=None):
        payload={'error':error}
        if isinstance(status,int):payload['status']=status
        if isinstance(error_kind,str) and error_kind:payload['errorKind']=error_kind
        body=json.dumps(payload,ensure_ascii=False).encode();headers={'X-Bridge-Key':self.bridge_key,'Content-Type':'application/json'}
        if claim_token:headers['X-Claim-Token']=claim_token
        self._report('POST',f"{self.worker_url.rstrip('/')}/api/bridge/steps/{step_id}/fail",headers,body,attempts)
