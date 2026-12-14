"""The flattened network: compact, and the same graph it was built from."""

import numpy as np
import pandas as pd
import pytest

from backend.core import search


def graph(ids, edges):
    """Node and edge frames shaped like the street tables: (u, v, key) index."""
    nodes = pd.DataFrame({"x": np.arange(len(ids), dtype=float), "y": 0.0}, index=ids)
    index = pd.MultiIndex.from_tuples([(u, v, 0) for u, v, _ in edges], names=["u", "v", "key"])
    return pd.DataFrame({"length": [m for _, _, m in edges]}, index=index), nodes


def leaving(network, node):
    """The (destination, edge, metres) rows leaving `node`, read off the arrays."""
    lo, hi = network.first[node], network.first[node + 1]
    return [(int(v), int(e), float(m))
            for (v, e), m in zip(network.links[lo:hi], network.spans[lo:hi])]


def test_each_node_owns_exactly_the_edges_that_leave_it():
    # Node ids unsorted and far apart, as osmnx's are; edges listed out of order.
    edges, nodes = graph([907, 12, 455], [(455, 12, 5.0), (907, 455, 3.0), (907, 12, 9.0)])
    network = search.flatten(edges, nodes)

    a, b, c = (network.position(n) for n in (907, 12, 455))
    # Edge numbers are positions in the edge table, which is what the weights
    # are indexed by; within a node they keep the table's order.
    assert leaving(network, a) == [(c, 1, 3.0), (b, 2, 9.0)]
    assert leaving(network, b) == []
    assert leaving(network, c) == [(b, 0, 5.0)]


def test_an_unknown_node_is_a_key_error_like_the_dict_it_replaced():
    edges, nodes = graph([907, 12], [(907, 12, 1.0)])
    network = search.flatten(edges, nodes)

    for missing in (1, 500, 10_000):
        with pytest.raises(KeyError):
            network.position(missing)


def test_the_arrays_are_compact():
    edges, nodes = graph([1, 2], [(1, 2, 1.0)])
    network = search.flatten(edges, nodes)

    assert network.links.dtype == np.int32
    assert network.spans.dtype == np.float64
