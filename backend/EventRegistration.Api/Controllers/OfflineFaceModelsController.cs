using System.Net;
using EventRegistration.Api.Models;
using EventRegistration.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace EventRegistration.Api.Controllers;

[ApiController]
[Route("api/face-models")]
[Authorize(Policy = Permissions.ConfirmRegistrationsPolicy)]
public class OfflineFaceModelsController(FaceEngineClient engine) : ControllerBase
{
    [HttpGet]
    public Task<IActionResult> Manifest(CancellationToken ct) => DownloadAsync(null, ct);

    [HttpGet("{file}")]
    public Task<IActionResult> Model(string file, CancellationToken ct)
    {
        if (!file.EndsWith(".onnx", StringComparison.OrdinalIgnoreCase) ||
            file.IndexOfAny(['/', '\\']) >= 0)
            return Task.FromResult<IActionResult>(NotFound());
        return DownloadAsync(file, ct);
    }

    private async Task<IActionResult> DownloadAsync(string? file, CancellationToken ct)
    {
        HttpResponseMessage? upstream;
        try
        {
            upstream = await engine.OpenModelAsync(file, ct);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested && ex is (HttpRequestException or TaskCanceledException))
        {
            return StatusCode(StatusCodes.Status502BadGateway);
        }

        using var response = upstream;
        if (response is null) return StatusCode(StatusCodes.Status503ServiceUnavailable);
        if (response.StatusCode == HttpStatusCode.NotFound) return NotFound();
        if (response.StatusCode != HttpStatusCode.OK) return StatusCode(StatusCodes.Status502BadGateway);

        Response.ContentType = file is null ? "application/json" : "application/octet-stream";
        Response.ContentLength = response.Content.Headers.ContentLength;
        Response.Headers.CacheControl = file is null ? "no-store" : "private, max-age=31536000, immutable";
        if (response.Headers.ETag is { } etag) Response.Headers.ETag = etag.ToString();
        await response.Content.CopyToAsync(Response.Body, ct);
        return new EmptyResult();
    }
}
