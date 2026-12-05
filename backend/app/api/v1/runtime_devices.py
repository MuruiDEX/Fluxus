"""Account-bound device enrollment and presence. No file access on these routes."""

from datetime import UTC, datetime
from hashlib import sha256
from hmac import compare_digest
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from app.api.v1.executions import _factory
from app.capabilities.runtime import retire_operations
from app.core.auth import check_client_contract
from app.core.identity import Identity, require_business
from app.persistence.models.runtime_device import RuntimeDevice
from app.persistence.models.runtime_operation import RuntimeOperation

router = APIRouter(
    prefix="/businesses/{business_id}/runtime/devices",
    dependencies=[Depends(check_client_contract)],
)
Member = Annotated[Identity, Depends(require_business)]
Proof = Annotated[str, Header(alias="X-Runtime-Proof", pattern=r"^[0-9a-f]{64}$")]


class DeviceRegistration(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^[0-9a-f]{32}$")


class DeviceView(BaseModel):
    id: str
    lastSeenAt: datetime
    revoked: bool


def _view(device: RuntimeDevice) -> DeviceView:
    return DeviceView(
        id=device.id, lastSeenAt=device.last_seen_at, revoked=device.revoked_at is not None
    )


def _device(business_id: str, user_id: str, device_id: str):
    return select(RuntimeDevice).where(
        RuntimeDevice.id == device_id,
        RuntimeDevice.business_id == business_id,
        RuntimeDevice.user_id == user_id,
    )


def _prove(device: RuntimeDevice | None, proof: str) -> None:
    if (
        device is None
        or device.revoked_at
        or not compare_digest(
            device.proof_digest,
            sha256(proof.encode()).hexdigest(),
        )
    ):
        raise HTTPException(status_code=404, detail="Active device unavailable in this scope.")


@router.get("")
async def list_devices(business_id: str, request: Request, member: Member) -> list[DeviceView]:
    async with _factory(request)() as db:
        rows = await db.scalars(
            select(RuntimeDevice)
            .where(
                RuntimeDevice.business_id == business_id,
                RuntimeDevice.user_id == member.user_id,
            )
            .order_by(RuntimeDevice.last_seen_at.desc())
            .limit(100)
        )
        return [_view(row) for row in rows]


@router.post("")
async def register_device(
    business_id: str,
    request: Request,
    body: DeviceRegistration,
    member: Member,
    proof: Proof,
) -> DeviceView:
    async with _factory(request)() as db, db.begin():
        enrolled = await db.scalar(
            insert(RuntimeDevice)
            .values(
                id=body.id,
                business_id=business_id,
                user_id=member.user_id,
                proof_digest=sha256(proof.encode()).hexdigest(),
                last_seen_at=datetime.now(UTC),
            )
            .on_conflict_do_nothing(index_elements=[RuntimeDevice.id])
            .returning(RuntimeDevice.id)
        )
        device = await db.scalar(_device(business_id, member.user_id, body.id).with_for_update())
        _prove(device, proof)
        assert device is not None
        if enrolled is not None:
            # Removing membership cascades the device, but deliberately retains attempt history.
            await retire_operations(db, business_id, RuntimeOperation.device_id == body.id)
        return _view(device)


@router.post("/{device_id}/heartbeat")
async def heartbeat(
    business_id: str,
    device_id: str,
    request: Request,
    member: Member,
    proof: Proof,
) -> DeviceView:
    async with _factory(request)() as db, db.begin():
        device = await db.scalar(_device(business_id, member.user_id, device_id).with_for_update())
        _prove(device, proof)
        assert device is not None
        device.last_seen_at = datetime.now(UTC)
        return _view(device)


@router.delete("/{device_id}")
async def revoke_device(
    business_id: str,
    device_id: str,
    request: Request,
    member: Member,
) -> DeviceView:
    async with _factory(request)() as db, db.begin():
        device = await db.scalar(_device(business_id, member.user_id, device_id).with_for_update())
        if device is None:
            raise HTTPException(status_code=404, detail="Device unavailable in this scope.")
        if device.revoked_at is None:
            device.revoked_at = datetime.now(UTC)
            await retire_operations(db, business_id, RuntimeOperation.device_id == device_id)
        return _view(device)
