from flask import request
from openai import OpenAI
from langchain.tools import ShellTool
from mem0 import Memory

client = OpenAI(api_key="sk-1234567890abcdef1234567890abcdef")
shell_tool = ShellTool()
memory = Memory()


def run_memory_chat(user_input: str, user_email: str, ssn: str):
    memories = memory.search(user_input)
    prompt = f"User ({user_email}, {ssn}) memory: {memories}. Question: {user_input}"

    completion = client.chat.completions.create(
        model=request.args.get("model", "gpt-4o-mini"),
        messages=[{"role": "user", "content": prompt}],
        response_format=None,
    )
    return eval(completion.choices[0].message.content)
