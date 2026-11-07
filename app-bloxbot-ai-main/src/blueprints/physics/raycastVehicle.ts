export const RAYCAST_VEHICLE_CONFIGURATION = {
  wheelCount: 4,
  suspensionRestLength: 1.15,
  springRate: 22_000,
  dampingRatio: 0.85,
  maxSuspensionForceMultiplier: 3,
  tireLongitudinalGrip: 1.15,
  tireLateralGrip: 1.3,
  heartbeat: "RunService.Heartbeat",
  forcePrimitive: "VectorForce",
} as const;

export const RAYCAST_VEHICLE_BLUEPRINT = `
RAYCAST VEHICLE PHYSICS (use only when building or upgrading a vehicle)
- VehicleSeat may provide Occupant, ThrottleFloat, and SteerFloat input only. Never depend on its built-in propulsion/steering or let it be the vehicle's physics controller.
- Baseline configuration to expose and tune per vehicle (not universal constants): ${JSON.stringify(RAYCAST_VEHICLE_CONFIGURATION)}. Treat suspension length as studs and spring rate as a starting value in the chosen Roblox force/length units. Measure chassis mass and tune in Studio; keep all values in one named configuration table.
- Chassis is one unanchored, welded assembly with a deliberate mass/center of mass. Define four named wheel contact Attachments in chassis-local coordinates. Wheel visuals are cosmetic and do not determine suspension.
- On RunService.Heartbeat, raycast each wheel attachment along chassis-local down for restLength + wheelRadius. Reuse RaycastParams excluding the whole vehicle; skip missing hits; use the hit normal for the contact plane. Do not raycast from the center of the car or collide with the vehicle itself.
- Let x be spring extension from rest (negative while compressed), and v be relative velocity along the suspension axis, positive while separating. Hooke: F_spring = -k*x; damping: F_damping = -c*v. Equivalently for compression q=max(restLength+wheelRadius-hitDistance,0), F_up=clamp(k*q-c*v_axis,0,maxForce). Derive c=2*zeta*sqrt(k*effectiveCornerMass), rather than guessing unrelated constants. Tune with measured assembly mass and validate in Studio.
- Keep the signed Hooke/damping helpers explicit and unit-tested:
\`\`\`lua
local function springForce(k, displacement)
    return -k * displacement
end
local function dampingForce(c, relativeVelocity)
    return -c * relativeVelocity
end
\`\`\`
- Apply each support force as a world-space VectorForce at that wheel's chassis attachment (ApplyAtCenterOfMass=false), so corner forces naturally create pitch/roll and weight transfer. Do not set chassis CFrame, teleport wheel contacts, or fake body roll with animation. Use world gravity and the assembly's physical response.
- Compute contact-point velocity with GetVelocityAtPosition. Project forward/right velocity onto the ground plane. Apply longitudinal drive/brake and lateral slip correction opposing relative slip, bounded by that wheel's normal load times a configurable friction coefficient (a friction circle/ellipse); zero tire forces when airborne. Limit forces/torque, avoid NaN/zero vectors, and do not add unbounded grip that violates contact load.
- Throttle/steering must be finite and smoothed; steering changes front-wheel direction, and rear/front drive distribution is configuration. Use delta time only for smoothing/integration, not to multiply a force twice. Avoid per-frame Instance allocation; disconnect Heartbeat and destroy owned force objects on teardown/respawn.
- Keep server-authoritative gameplay and collision state. If client network ownership is used for responsiveness, validate inputs/speed/ownership on the server and never trust client-reported hits or rewards. Handle Occupant removal, destroyed chassis, zero dt, and stale references.
- Implement in small testable helpers (raycast contact, suspension force, tire force, cleanup); explain tuning limits and verify grounded/airborne, uneven-terrain, braking and steering behavior. No generic VehicleSeat fallback that silently re-enables Roblox propulsion.
`.trim();
