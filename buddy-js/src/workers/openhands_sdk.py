"""OpenHands SDK worker protocol. Local workspace is NOT a security sandbox.
JSON lines on stdout, explicit allow/deny on stdin; SDK diagnostics go to stderr.
"""
import json
import os
import sys

# Third-party libraries may print banners. Keep the protocol stream separate.
protocol = sys.stdout
sys.stdout = sys.stderr

def send(payload):
    protocol.write(json.dumps(payload, ensure_ascii=True, separators=(',', ':')) + '\n')
    protocol.flush()

def main():
    from openhands.sdk import LLM, Agent, Conversation, Tool
    from openhands.sdk.conversation.state import ConversationExecutionStatus, ConversationState
    from openhands.sdk.security.confirmation_policy import AlwaysConfirm
    from openhands.tools.file_editor import FileEditorTool
    from openhands.tools.terminal import TerminalTool

    initial = json.loads(sys.stdin.readline())
    model = os.environ.get('LLM_MODEL', '').strip()
    key = os.environ.get('LLM_API_KEY', '').strip()
    if not model or not key:
        raise RuntimeError('LLM_MODEL and LLM_API_KEY must be set for the SDK worker')
    llm = LLM(model=model, api_key=key, base_url=os.environ.get('LLM_BASE_URL') or None)
    agent = Agent(llm=llm, tools=[Tool(name=TerminalTool.name), Tool(name=FileEditorTool.name)], mcp_config=initial.get('mcpConfig', {}))
    def on_event(event):
        kind = type(event).__name__
        tool = getattr(event, 'tool_name', None)
        send({'type':'event', 'kind':kind, 'tool':tool if isinstance(tool, str) else None})
    conversation = Conversation(agent=agent, workspace=initial['root'], callbacks=[on_event], max_iteration_per_run=50, visualizer=None)
    conversation.set_confirmation_policy(AlwaysConfirm())
    conversation.send_message(initial['prompt'])
    for _ in range(100):
        status = conversation.state.execution_status
        if status == ConversationExecutionStatus.FINISHED:
            send({'type':'result', 'ok':True, 'reason':'SDK conversation finished; verification still required'})
            return
        if status in (ConversationExecutionStatus.ERROR, ConversationExecutionStatus.STUCK, ConversationExecutionStatus.DELETING):
            raise RuntimeError(f'SDK conversation ended in {status}')
        if status == ConversationExecutionStatus.WAITING_FOR_CONFIRMATION:
            actions = ConversationState.get_unmatched_actions(conversation.state.events)
            if not actions or len(actions) > 10:
                raise RuntimeError('invalid pending actions; refusing to proceed')
            previews = []
            for action in actions:
                # Send exact full action data for human inspection; never approve
                # if it cannot be represented completely within the budget.
                raw = action.action.model_dump(mode='json')
                encoded = json.dumps(raw, ensure_ascii=True, sort_keys=True)
                if len(encoded) > 16000:
                    raise RuntimeError('pending action too large to review safely')
                previews.append({'tool': str(action.tool_name), 'action': raw})
            send({'type':'approval', 'actions':previews})
            line = sys.stdin.readline()
            try: decision = json.loads(line)
            except Exception: decision = {}
            if decision.get('allow') is not True:
                conversation.reject_pending_actions('Operator denied the pending action')
                send({'type':'result', 'ok':False, 'reason':'operator denied action'})
                return
        conversation.run()
    raise RuntimeError('SDK confirmation/iteration limit reached')

if __name__ == '__main__':
    try: main()
    except Exception as e:
        message = str(e)[:300]
        secret = os.environ.get('LLM_API_KEY', '')
        if secret: message = message.replace(secret, '[redacted]')
        send({'type':'result', 'ok':False, 'reason': f'SDK worker failed: {type(e).__name__}: {message}'})
        sys.exit(1)
