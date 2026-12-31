/**
 * Minimal ABIs, extracted from the fxhash monorepo generated ABIs (MIT).
 * Only the fragments whitehash needs to read ownership and metadata.
 */
import { parseAbi } from "viem"

/** FxIssuerFactory — emitted when a new FxGenArt721 collection is deployed. */
export const issuerFactoryAbi = parseAbi([
  "event ProjectCreated(uint96 indexed _projectId, address indexed _genArtToken, address indexed _owner)",
  "function projectId() view returns (uint96)",
  "function projects(uint96 projectId) view returns (address)",
])

/** The factory behind open form projects. Projects are numbered from 1. */
export const openFormFactoryAbi = parseAbi([
  "function projectId() view returns (uint256)",
  "function projects(uint256 projectId) view returns (address)",
])

/** An open form project's ERC-721 contract, which is also ERC721Enumerable. */
export const openFormTokenAbi = parseAbi([
  "function tokenOfOwnerByIndex(address owner, uint256 index) view returns (uint256)",
  "function tokenInfo(uint256 tokenId) view returns (uint256 mintPrice, uint256 version, bytes32 seed, bool metadataLocked)",
  "function versionInfo(uint256 version) view returns (address renderer, string mutableURI, string immutableURI, uint256 lastIteration, address onchainPointer)",
  "function getTokenLineage(uint256 tokenId, uint256 limit) view returns (uint256[] lineage, address[] owners)",
])

/** FxGenArt721 (ERC-721) — the per-collection token contract. */
export const genArtAbi = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function tokenURI(uint256 tokenId) view returns (string)",
  "function balanceOf(address owner) view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function name() view returns (string)",
  "function genArtInfo(uint256 tokenId) view returns (address minter, bytes32 seed, bytes fxParams)",
  "function metadataInfo() view returns (bytes baseURI, address onchainPointer)",
])
