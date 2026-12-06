from fastapi import FastAPI

app = FastAPI(title="Personal API", version="0.1.0")


@app.get("/")
def root() -> dict:
    return {"status": "ok", "message": "Personal API is running. See /docs."}
