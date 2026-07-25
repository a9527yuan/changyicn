import base64
import email
import email.policy
import http.client
import json
import unittest
import urllib.error
from email.message import Message
from unittest.mock import patch

from bridge.client import BridgeClient, ImageResultError, UrlTransport, validate_public_https_url
from bridge.runner import process_step, run, validate_step

class T:
    def __init__(self, responses): self.responses=list(responses); self.calls=[]
    def request(self, method,url,headers=None,body=None): self.calls.append((method,url,headers or {},body)); return self.responses.pop(0)

class DownloadTransport(T):
    def download_result(self,url,validator,trusted_hosts): return b'not-png'

class RedirectOpener:
    def __init__(self): self.calls=[]
    def open(self,request,timeout=None):
        self.calls.append(request.full_url)
        headers=Message(); headers['Location']='https://evil.example/a.png'
        raise urllib.error.HTTPError(request.full_url,302,'redirect',headers,None)
class QualityTests(unittest.TestCase):
    def test_strict_result_shapes_and_base64(self):
        for raw in [b'[]', b'{}', b'{"data":[]}', b'{"data":[1]}', b'{"data":[{"b64_json":"%%%"}]}', b'{"data":[{"url":1}]}']:
            c=BridgeClient('w','b','a',T([(200,raw,{})]))
            with self.assertRaises(ImageResultError): c.generate('p','m','square')

    def test_bridge_defensively_rejects_non_png_downloader_result(self):
        raw=json.dumps({'data':[{'url':'https://cdn.example/a.png'}]}).encode()
        c=BridgeClient('w','b','a',DownloadTransport([(200,raw,{})]),result_url_validator=lambda u:None,trusted_result_hosts=('cdn.example',))
        with self.assertRaisesRegex(ImageResultError,'PNG'): c.generate('p','m','square')

    @patch('bridge.client.urllib.request.build_opener')
    def test_redirect_to_untrusted_host_is_rejected(self,build):
        opener=RedirectOpener(); build.return_value=opener
        with self.assertRaisesRegex(ImageResultError,'trusted'):
            UrlTransport().download_result('https://cdn.example/a.png',lambda u:None,('cdn.example',))
        self.assertEqual(opener.calls,['https://cdn.example/a.png'])
    def test_url_result_requires_image_and_caps_40mib(self):
        result=json.dumps({'data':[{'url':'https://public.example/a.png'}]}).encode()
        c=BridgeClient('w','b','a',T([(200,result,{}),(200,b'x',{'Content-Type':'text/plain'})]), result_url_validator=lambda u: None)
        with self.assertRaises(ImageResultError): c.generate('p','m','square')
        c=BridgeClient('w','b','a',T([(200,result,{}),(200,b'x'*(40*1024*1024+1),{'Content-Type':'image/png'})]), result_url_validator=lambda u: None)
        with self.assertRaises(ImageResultError): c.generate('p','m','square')

    @patch('bridge.client.socket.getaddrinfo')
    def test_url_validator_rejects_local_and_private(self, resolve):
        for url in ['http://public.example/a','https://localhost/a','https://127.0.0.1/a','https://[::1]/a']:
            with self.assertRaises(ImageResultError): validate_public_https_url(url)
        resolve.return_value=[(2,1,6,'',('10.0.0.1',443))]
        with self.assertRaises(ImageResultError): validate_public_https_url('https://private.example/a')

    def test_oversized_json_and_decoded_png_are_rejected(self):
        c=BridgeClient('w','b','a',T([(200,b'x'*(60*1024*1024+1),{})]))
        with self.assertRaises(ImageResultError): c.generate('p','m','square')
        huge=b'\x89PNG\r\n\x1a\n'+b'x'*(40*1024*1024)
        raw=json.dumps({'data':[{'b64_json':base64.b64encode(huge).decode()}]}).encode()
        c=BridgeClient('w','b','a',T([(200,raw,{})]))
        with self.assertRaises(ImageResultError): c.generate('p','m','square')

    def test_result_host_must_be_operator_trusted(self):
        raw=json.dumps({'data':[{'url':'https://cdn.example/a.png'}]}).encode()
        c=BridgeClient('w','b','a',T([(200,raw,{})]),result_url_validator=lambda u:None)
        with self.assertRaisesRegex(ImageResultError,'trusted'): c.generate('p','m','square')
        c=BridgeClient('w','b','a',T([(200,raw,{}),(200,b'\x89PNG\r\n\x1a\n',{'Content-Type':'image/png'})]),result_url_validator=lambda u:None,trusted_result_hosts=('example',))
        self.assertTrue(c.generate('p','m','square').startswith(b'\x89PNG'))

    def test_rejects_non_png_result(self):
        raw=json.dumps({'data':[{'b64_json':base64.b64encode(b'jpeg').decode()}]}).encode()
        with self.assertRaisesRegex(ImageResultError,'PNG'): BridgeClient('w','b','a',T([(200,raw,{})])).generate('p','m','square')
    def test_reference_caps_before_transport(self):
        c=BridgeClient('w','b','a',T([]))
        with self.assertRaisesRegex(ImageResultError,'at most 10'): c.edit_images([b'x']*11,'p','m','square')
        with self.assertRaisesRegex(ImageResultError,'60 MiB'): c.edit_images([b'x'*(60*1024*1024+1)],'p','m','square')

    def test_multipart_has_inferred_types_and_order(self):
        enc=base64.b64encode(b'\x89PNG\r\n\x1a\n'+b'ok').decode(); t=T([(200,json.dumps({'data':[{'b64_json':enc}]}).encode(),{})]); c=BridgeClient('w','b','a',t)
        c.edit_images([b'\xff\xd8\xffjpeg',b'RIFFxxxxWEBPdata'], 'p','m','square')
        ct=t.calls[0][2]['Content-Type']; msg=email.message_from_bytes((f'Content-Type: {ct}\r\nMIME-Version: 1.0\r\n\r\n'.encode()+t.calls[0][3]),policy=email.policy.default)
        parts=[p for p in msg.iter_attachments() if p.get_filename()]; self.assertEqual([p.get_content_type() for p in parts],['image/jpeg','image/webp']); self.assertEqual([p.get_payload(decode=True) for p in parts],[b'\xff\xd8\xffjpeg',b'RIFFxxxxWEBPdata'])

    def test_claim_validation_has_no_io(self):
        invalid=[{'id':'x','taskType':'image_generation','prompt':'','model':'m','ratio':'square'}, {'id':'x','taskType':'image_reference_edit','prompt':'p','model':'m','ratio':'source','referenceAssetKeys':[]}, {'id':'x','taskType':'sofa_pipeline','kind':'replace'}]
        for step in invalid:
            with self.assertRaises(ValueError): validate_step(step)

class CumulativeClient:
    def __init__(self): self.calls=[]
    def download_asset(self,key,max_bytes=None):
        self.calls.append((key,max_bytes))
        if key=='a': return b'a'*(40*1024*1024)
        if key=='b': return b'b'*(20*1024*1024+1)
        raise AssertionError('later reference downloaded')
    def fail(self,sid,error): self.calls.append(('fail',sid))

class CumulativeTests(unittest.TestCase):
    def test_runner_stops_reference_download_at_60mib(self):
        c=CumulativeClient()
        with self.assertRaises(ImageResultError): process_step(c,{'id':'r','taskType':'image_reference_edit','prompt':'p','model':'m','ratio':'source','referenceAssetKeys':['a','b','c']},'m')
        self.assertEqual([x[0] for x in c.calls[:2]],['a','b'])
        self.assertNotIn('c',[x[0] for x in c.calls])
class FakeRunClient:
    def __init__(self, errors): self.errors=iter(errors)
    def claim(self):
        value=next(self.errors)
        if isinstance(value,BaseException): raise value
        return value

class StatusError(RuntimeError):
    def __init__(self,status): self.status=status; super().__init__(f'service failure {status}')

class RunTests(unittest.TestCase):
    def test_remote_disconnect_is_retried_without_stopping_bridge(self):
        client=FakeRunClient([http.client.RemoteDisconnected('temporary disconnect'),KeyboardInterrupt()]); sleeps=[]
        run(client=client,model='m',sleep=sleeps.append,process=lambda *a: None)
        self.assertEqual(sleeps,[30])

    def test_retry_30_then_60_and_circuit_300(self):
        client=FakeRunClient([StatusError(503),StatusError(503),StatusError(503),KeyboardInterrupt()]); sleeps=[]
        run(client=client,model='m',sleep=sleeps.append,process=lambda *a: None)
        self.assertEqual(sleeps,[30,60,300])
    def test_rate_limit_uses_retry_30_then_60_and_circuit_300(self):
        client=FakeRunClient([StatusError(429),StatusError(429),StatusError(429),KeyboardInterrupt()]); sleeps=[]
        run(client=client,model='m',sleep=sleeps.append,process=lambda *a: None)
        self.assertEqual(sleeps,[30,60,300])
    def test_unrelated_number_is_not_service_status(self):
        client=FakeRunClient([RuntimeError('job 5032 failed'),KeyboardInterrupt()]); sleeps=[]
        run(client=client,model='m',sleep=sleeps.append,process=lambda *a: None)
        self.assertEqual(sleeps,[30])

if __name__=='__main__': unittest.main()






