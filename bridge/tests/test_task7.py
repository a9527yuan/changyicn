import json
import unittest
from bridge.client import BridgeClient

class T:
    def __init__(self, responses): self.responses=list(responses); self.calls=[]
    def request(self, method,url,headers=None,body=None): self.calls.append((method,url,headers or {},body)); return self.responses.pop(0)

class Task7ClientTests(unittest.TestCase):
    def test_models_and_heartbeat_do_not_send_local_api_key_to_worker(self):
        t=T([(200,json.dumps({'data':[{'id':'gpt-image-2'},{'id':'text'}]}).encode(),{}),(200,b'{}',{})])
        c=BridgeClient('https://worker','bridge-secret','local-secret',t)
        models=c.models(); c.heartbeat(models)
        self.assertEqual(models,['gpt-image-2','text'])
        self.assertEqual(t.calls[0][2]['Authorization'],'Bearer local-secret')
        self.assertNotIn('Authorization',t.calls[1][2])
        self.assertNotIn(b'local-secret',t.calls[1][3])

    def test_terminal_reports_retry_with_same_claim_token(self):
        t=T([(503,b'',{}),(200,b'{}',{})])
        c=BridgeClient('w','b','a',t)
        c.complete('s',b'png','token',attempts=2)
        self.assertEqual([call[2]['X-Claim-Token'] for call in t.calls],['token','token'])

if __name__=='__main__': unittest.main()
