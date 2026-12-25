<#macro content>
    <#if ((client.clientId)!"") == "xenon-web" && (client.baseUrl)?has_content>
        <a class="xenon-auth-home-link" href="${client.baseUrl}">
            ${msg("xenonBackToHome")}
        </a>
    </#if>
    <span id="xenon-auth-ready" hidden></span>
</#macro>
