from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from starlette.exceptions import HTTPException

from .features import VERSION, router, snapshot

app = FastAPI(
    title="memoire-rivieres", version=VERSION, openapi_url="/api/openapi.json", docs_url=None, redoc_url=None,
    servers=[{"url": "/projects/memoire-rivieres/"}],
)
app.include_router(router, prefix="/api/v1")


@app.exception_handler(RequestValidationError)
def invalid(_: Request, error: RequestValidationError) -> JSONResponse:
    """Même forme que les autres refus : code, message, paramètre."""
    first = error.errors()[0]
    return JSONResponse({"detail": {"code": "invalid_parameter", "message": first["msg"], "parameter": str(first["loc"][-1])}}, 422)


# Refus que FastAPI prononce lui-même, avec un simple texte anglais.
ROUTING = {404: {"code": "unknown_path", "message": "Cette adresse n'existe pas."},
           405: {"code": "method_not_allowed", "message": "Cette adresse accepte seulement GET et HEAD."}}


@app.exception_handler(HTTPException)
async def refused(request: Request, error: HTTPException) -> Response:
    """Les refus de l'API ont déjà leur code ; les autres le reçoivent ici. Les en-têtes, dont Allow, sont gardés."""
    if isinstance(error.detail, str) and error.status_code in ROUTING:
        error = HTTPException(error.status_code, ROUTING[error.status_code], error.headers)
    return await http_exception_handler(request, error)


@app.get("/health")
def health() -> dict:
    """Contrat commun : status, version livrée, instantané de données ou null."""
    return {"status": "ok", "version": VERSION, "data": snapshot()}
