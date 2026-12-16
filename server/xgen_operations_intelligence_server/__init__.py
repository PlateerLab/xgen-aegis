"""Operations Intelligence search server: OmniFuse over the governance graph, and LLM tool calling that only proposes actions."""
import os

# Variables set under the former prefix keep working.
for _k, _v in list(os.environ.items()):
    if _k.startswith("AEGIS_"):
        os.environ.setdefault("OPS_INTEL_" + _k[6:], _v)

from .agent import ask  # noqa: E402
from .index import GovernanceIndex, explore, index_from

__all__ = ["GovernanceIndex", "ask", "explore", "index_from"]
__version__ = "0.1.0"
