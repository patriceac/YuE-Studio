"""Optional local Windows lyrics and title assistant, using BF16 model weights."""
import json
import sys

MODEL = "Qwen/Qwen2.5-1.5B-Instruct"


def main():
    from huggingface_hub import snapshot_download
    setup = sys.argv[1:] == ["download"]
    model_dir = snapshot_download(MODEL, local_files_only=not setup,
                                  allow_patterns=["*.safetensors", "*.json", "*.txt", "*.model", "LICENSE*"])
    if setup:
        return
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer
    req = json.load(sys.stdin)
    title_only = req["action"] == "title"
    instruction = ("Return only one evocative song title, two to five words." if title_only else
                   "Write original singable song lyrics with [Verse], [Chorus] and [Bridge] section labels. "
                   "Follow the requested language and style. Return only the finished lyrics.")
    tokenizer = AutoTokenizer.from_pretrained(model_dir, local_files_only=True)
    model = AutoModelForCausalLM.from_pretrained(model_dir, dtype=torch.bfloat16, local_files_only=True).eval()
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model.to(device)
    messages = [{"role": "system", "content": instruction},
                {"role": "user", "content": json.dumps(req, ensure_ascii=False)}]
    prompt = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    inputs = tokenizer(prompt, return_tensors="pt").to(device)
    with torch.inference_mode():
        ids = model.generate(**inputs, max_new_tokens=24 if title_only else 640, do_sample=True,
                             temperature=0.8, top_p=0.93, pad_token_id=tokenizer.eos_token_id)
    print(json.dumps({"text": tokenizer.decode(ids[0, inputs.input_ids.shape[1]:], skip_special_tokens=True).strip()}))


if __name__ == "__main__":
    main()
