"""Random username generator for Reconnect chat."""

import random

ADJECTIVES = [
    "Swift", "Brave", "Cosmic", "Daring", "Epic", "Fierce", "Golden",
    "Hyper", "Iron", "Jade", "Keen", "Lunar", "Mystic", "Noble",
    "Omega", "Prism", "Quick", "Royal", "Storm", "Turbo", "Ultra",
    "Vivid", "Wild", "Xenon", "Zen", "Blaze", "Cipher", "Delta",
    "Echo", "Flux", "Granite", "Havoc", "Ignite", "Jet", "Krypton",
    "Lumen", "Mach", "Neon", "Onyx", "Pixel", "Quartz", "Radiant",
    "Sonic", "Titan", "Umbra", "Volt", "Warp", "Apex", "Bolt",
    "Crimson", "Drift", "Ember", "Frost", "Glitch", "Haze", "Ivory",
    "Jinx", "Karma", "Lithium", "Magnet", "Nebula", "Orbit", "Pulse",
    "Quantum", "Rogue", "Shard", "Trace", "Venom", "Wraith", "Zephyr",
    "Astral", "Binary", "Chrome", "Dynamo", "Electro", "Fable", "Glyph",
    "Helix", "Infra", "Jolt", "Kinetic", "Laser", "Micro", "Nitro",
    "Optic", "Phantom", "Ripple", "Stealth", "Techno", "Vector", "Zenith",
]

NOUNS = [
    "Falcon", "Panda", "Wolf", "Phoenix", "Dragon", "Tiger", "Eagle",
    "Shark", "Hawk", "Lion", "Cobra", "Raven", "Fox", "Bear",
    "Viper", "Lynx", "Orca", "Jaguar", "Mantis", "Panther",
    "Raptor", "Stallion", "Condor", "Bison", "Crane", "Gecko",
    "Hornet", "Ibis", "Jackal", "Koala", "Lemur", "Moose",
    "Newt", "Osprey", "Puma", "Quail", "Robin", "Sphinx",
    "Toucan", "Urchin", "Vulture", "Wombat", "Yak", "Zebra",
    "Badger", "Coyote", "Dolphin", "Ferret", "Gryphon", "Heron",
    "Iguana", "Kestrel", "Lobster", "Mongoose", "Narwhal", "Otter",
    "Pelican", "Raccoon", "Scorpion", "Turtle", "Unicorn", "Wolverine",
    "Sparrow", "Mustang", "Cheetah", "Pegasus", "Kraken", "Wyvern",
    "Basilisk", "Chimera", "Hydra", "Minotaur", "Cerberus", "Triton",
]


def generate_random_name() -> str:
    """Generate a random username like 'SwiftFalcon42'."""
    adj = random.choice(ADJECTIVES)
    noun = random.choice(NOUNS)
    num = random.randint(1, 99)
    return f"{adj}{noun}{num}"
