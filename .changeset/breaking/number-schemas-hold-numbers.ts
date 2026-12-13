import { Descriptor } from "@typeonce/ritmo"
import { z } from "zod"

// ---case a schema cannot take a number or a string---
Descriptor.ConstructedComponent(z.union([z.int(), z.string().min(2)]))("Break/Owner")

// ---case a schema cannot take a number or undefined---
Descriptor.ConstructedComponent(z.number().optional())("Break/Target")

// ---case a field schema cannot take a number or undefined---
Descriptor.ConstructedComponent({ target: z.int().optional(), range: z.number() })("Break/Aim")

// ---case a field schema cannot take a number or a literal---
Descriptor.ConstructedComponent({ hp: z.union([z.int(), z.literal("none")]) })("Break/Health")
