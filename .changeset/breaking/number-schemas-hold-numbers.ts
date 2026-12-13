import { Descriptor } from "@typeonce/ritmo"
import { z } from "zod"

// ---case a schema cannot take a number or a refined string---
Descriptor.ConstructedComponent(z.union([z.int(), z.string().min(2)]))("Break/Owner")

// ---case a schema cannot take a number or a string---
Descriptor.ConstructedComponent(z.union([z.number(), z.string()]))("Break/Label")

// ---case a field schema cannot take json---
Descriptor.ConstructedComponent({ data: z.json(), at: z.number() })("Break/Save")

// ---case a field schema cannot take a number or a literal string---
Descriptor.ConstructedComponent({ hp: z.union([z.int(), z.literal("none")]) })("Break/Health")

// ---case a schema cannot decode to any---
Descriptor.ConstructedComponent(z.any().refine((value) => Number.isInteger(value)))("Break/Level")

// ---case a field schema cannot decode to any---
Descriptor.ConstructedComponent({ level: z.any(), at: z.number() })("Break/Levels")
